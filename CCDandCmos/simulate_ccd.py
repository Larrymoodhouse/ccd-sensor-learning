#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""CCD 基础仿真：亲手“调”出饱和、CTI 拖尾与噪声图像。

用法
----
    python simulate_ccd.py
        打开交互窗口，拖动底部 4 个滑块实时观察画面。

    python simulate_ccd.py --demo
        不弹窗，生成四种典型现象的对照图 simulation_demo.png。

    python simulate_ccd.py --out my_run.png --exposure 2.5 --cti 0.03 --read-noise 60 --dark 300
        按指定参数生成一张分析图（4 幅图像 + 亮星行剖面）。

依赖
----
    pip install -r requirements.txt

物理模型（简化但保留因果链）
----------------------------
    1. 收集：光子 × 量子效率 QE × 曝光时间 + 暗电流 → 泊松散粒噪声
    2. 饱和：电子数超过满阱容量 full_well 的部分被截断
    3. 转移：串行读出时，每次转移把 cti 比例的电荷留在原势阱（CTI = 1 - CTE），
       拖尾出现在读出顺序中亮像元的后面，且越靠右（经过转移次数越多）的像元越严重。
       真实科学级 CCD 的 CTI 常小于 1e-4，这里为便于观察故意放大到 1e-2 量级；
       一个读出周期内仍未移出的少量残余电荷忽略不计。
    4. 读出：叠加高斯读出噪声，得到最终图像。
"""

from __future__ import annotations

import argparse
import os
from dataclasses import dataclass, replace
from pathlib import Path

import numpy as np

# 图像尺寸：(行, 列)。列方向就是串行读出方向，输出放大器在左侧，从左到右读出。
SHAPE = (160, 240)

# 合成场景里的星： (行, 列, 峰值光子通量 photons/s, 高斯半径 px)
# 第一颗是主亮星，行号用于画水平剖面。
STARS = [
    (56, 150, 18000.0, 2.5),
    (38, 204, 3600.0, 2.2),
    (118, 58, 3200.0, 2.0),
    (130, 186, 1500.0, 1.8),
    (84, 28, 900.0, 1.6),
    (26, 88, 750.0, 1.5),
    (142, 116, 550.0, 1.7),
    (76, 222, 650.0, 1.5),
    (104, 166, 420.0, 1.4),
    (18, 120, 300.0, 1.3),
]
BRIGHT_STAR_ROW = STARS[0][0]

# 显示拉伸：所有图像共用 0 ~ 1.5×满阱 的色标，并做 gamma 压缩，
# 让暗部噪声与亮星拖尾能同时看清（否则线性色标下暗部变化几乎不可见）。
DISPLAY_GAMMA = 0.42


@dataclass
class SimParams:
    exposure: float = 1.0        # 曝光时间 (s)
    cti: float = 0.0015          # 电荷转移低效（每次转移滞留比例，演示值已放大）
    read_noise: float = 20.0     # 读出噪声 RMS (e-)
    dark_current: float = 50.0   # 每像元累积的暗电流电子数 (e-)
    qe: float = 0.8              # 量子效率
    full_well: float = 20000.0   # 满阱容量 (e-)
    seed: int = 42
    noise: bool = True           # False 时关闭散粒噪声与读出噪声，用于纯模型对照


def make_scene(shape: tuple[int, int] = SHAPE) -> np.ndarray:
    """生成合成星场：暗背景 + 缓慢梯度 + 若干高斯亮斑，返回光子通量 (photons/s)。"""
    rows, cols = shape
    yy, xx = np.mgrid[0:rows, 0:cols].astype(np.float64)
    flux = 12.0 + 14.0 * xx / (cols - 1) + 8.0 * yy / (rows - 1)
    for r0, c0, peak, sigma in STARS:
        dr = yy - r0
        dc = xx - c0
        flux += peak * np.exp(-(dr * dr + dc * dc) / (2.0 * sigma * sigma))
    return flux


def serial_transfer(charge: np.ndarray, cti: float) -> np.ndarray:
    """模拟串行寄存器逐列转移电荷。

    约定：输出放大器在左侧，第 0 列先被读出，随后依次读出第 1、2、... 列。
    每个时钟周期，每个势阱保留 cti 比例的电荷，其余 (1-cti) 移向左侧相邻势阱；
    因此亮像元的电荷会有一部分滞后 1、2、... 个读出周期，在图像上表现为向右的拖尾。
    """
    if cti <= 0.0:
        return charge.astype(np.float64, copy=True)

    p = 1.0 - cti
    rows, cols = charge.shape
    wells = charge.astype(np.float64, copy=True)
    output = np.empty_like(wells)

    for t in range(cols):
        output[:, t] = p * wells[:, 0]
        new_wells = np.empty_like(wells)
        new_wells[:, :-1] = cti * wells[:, :-1] + p * wells[:, 1:]
        new_wells[:, -1] = cti * wells[:, -1]
        wells = new_wells

    # 少量在 N 个周期内仍未移出的残余电荷被忽略，不进入本帧图像。
    return output


def simulate(scene: np.ndarray, params: SimParams) -> dict[str, np.ndarray | float | int]:
    """跑一遍“收集 → 饱和 → 转移 → 读出”，返回各阶段图像与统计量。"""
    rng = np.random.default_rng(params.seed)

    ideal = scene * params.exposure * params.qe
    mean_collected = ideal + params.dark_current

    if params.noise:
        collected = rng.poisson(mean_collected).astype(np.float64)
    else:
        collected = mean_collected.astype(np.float64, copy=True)

    saturated = np.minimum(collected, params.full_well)
    transferred = serial_transfer(saturated, params.cti)

    if params.noise and params.read_noise > 0.0:
        final = transferred + rng.normal(0.0, params.read_noise, size=transferred.shape)
    else:
        final = transferred.copy()

    sat_count = int(np.count_nonzero(collected > params.full_well))
    return {
        "ideal": ideal,
        "collected": collected,
        "saturated": saturated,
        "transferred": transferred,
        "final": final,
        "sat_count": sat_count,
        "peak_collected": float(collected.max()),
        "peak_transferred": float(transferred.max()),
        "peak_final": float(final.max()),
    }


def _setup_chinese_font(plt) -> None:
    """选择系统已安装的中文字体，避免中文变成方框。"""
    from matplotlib import font_manager

    available = {font.name for font in font_manager.fontManager.ttflist}
    preferred = [
        "Microsoft YaHei",
        "SimHei",
        "Noto Sans CJK SC",
        "PingFang SC",
        "WenQuanYi Zen Hei",
        "Arial Unicode MS",
    ]
    chosen = [name for name in preferred if name in available]
    plt.rcParams["font.sans-serif"] = chosen + ["DejaVu Sans"]
    plt.rcParams["axes.unicode_minus"] = False


def _display_ready(image: np.ndarray) -> np.ndarray:
    """把图像裁剪到非负，供 PowerNorm 显示（读出噪声可能让暗像元为负）。"""
    return np.clip(np.asarray(image, dtype=np.float64), 0.0, None)


def _saturation_overlay(collected: np.ndarray, full_well: float) -> np.ndarray:
    """返回 RGBA 覆盖层：给达到满阱的像元描一圈青色边框。"""
    mask = collected > full_well
    rgba = np.zeros(mask.shape + (4,), dtype=np.float64)
    if not mask.any():
        return rgba
    padded = np.pad(mask, 1, mode="constant", constant_values=False)
    interior = (
        padded[:-2, 1:-1] & padded[2:, 1:-1] &
        padded[1:-1, :-2] & padded[1:-1, 2:]
    )
    boundary = mask & ~interior
    rgba[boundary] = (0.25, 0.88, 1.0, 0.95)
    return rgba


def _summary_text(result: dict, params: SimParams) -> str:
    return (
        f"曝光 {params.exposure:.2f} s · 峰值收集 {result['peak_collected']:,.0f} e- · "
        f"满阱 {params.full_well:,.0f} e- · 饱和像元 {result['sat_count']} · "
        f"CTI {params.cti:.4f} · 读出噪声 {params.read_noise:.0f} e- · 暗流 {params.dark_current:.0f} e-"
    )


def _console_summary(result: dict, params: SimParams) -> None:
    print(
        f"[params] exposure={params.exposure:.2f}s cti={params.cti:.4f} "
        f"read_noise={params.read_noise:.0f}e- dark={params.dark_current:.0f}e- noise={params.noise}"
    )
    print(
        f"[stats ] peak_collected={result['peak_collected']:.0f}e- "
        f"peak_transferred={result['peak_transferred']:.0f}e- "
        f"peak_final={result['peak_final']:.0f}e- saturated_pixels={result['sat_count']}"
    )


def build_analysis_figure(params: SimParams, interactive: bool = True):
    """构建 4 阶段图像 + 亮星行剖面（可选底部滑块）。"""
    import matplotlib.pyplot as plt
    from matplotlib.colors import PowerNorm
    from matplotlib.gridspec import GridSpec

    _setup_chinese_font(plt)
    scene = make_scene()
    result = simulate(scene, params)

    base_cmap = plt.get_cmap("magma")
    low_color = base_cmap(0.0)
    cmap = base_cmap.with_extremes(bad=low_color, under=low_color)
    norm = PowerNorm(gamma=DISPLAY_GAMMA, vmin=0.0, vmax=params.full_well * 1.5)

    fig_height = 8.8 if interactive else 8.0
    fig = plt.figure(figsize=(13.4, fig_height), dpi=100)
    try:
        fig.canvas.manager.set_window_title("CCD 基础仿真：饱和 / CTI 拖尾 / 噪声")
    except Exception:
        pass

    bottom = 0.205 if interactive else 0.085
    gs = GridSpec(
        2, 4,
        figure=fig,
        width_ratios=[1.0, 1.0, 1.0, 0.045],
        height_ratios=[1.0, 1.0],
        left=0.055, right=0.935, top=0.885, bottom=bottom,
        wspace=0.24, hspace=0.38,
    )
    ax_ideal = fig.add_subplot(gs[0, 0])
    ax_sat = fig.add_subplot(gs[0, 1])
    ax_cti = fig.add_subplot(gs[0, 2])
    ax_final = fig.add_subplot(gs[1, 0])
    ax_prof = fig.add_subplot(gs[1, 1:3])
    cax = fig.add_subplot(gs[:, 3])

    im_kw = dict(cmap=cmap, norm=norm, interpolation="nearest", aspect="equal")
    im_ideal = ax_ideal.imshow(_display_ready(result["ideal"]), **im_kw)
    im_sat = ax_sat.imshow(_display_ready(result["saturated"]), **im_kw)
    im_sat_edge = ax_sat.imshow(
        _saturation_overlay(result["collected"], params.full_well),
        interpolation="nearest", aspect="equal",
    )
    im_cti = ax_cti.imshow(_display_ready(result["transferred"]), **im_kw)
    im_final = ax_final.imshow(_display_ready(result["final"]), **im_kw)

    for ax in (ax_ideal, ax_sat, ax_cti, ax_final):
        ax.set_xticks([])
        ax.set_yticks([])
    ax_cti.set_xlabel("列索引（读出顺序 →）", fontsize=8.5, labelpad=3)
    ax_final.set_xlabel("列索引（读出顺序 →）", fontsize=8.5, labelpad=3)

    cbar = fig.colorbar(im_ideal, cax=cax)
    ticks = [t for t in (0, 100, 1000, 5000, 20000, 30000) if t <= norm.vmax]
    cbar.set_ticks(ticks)
    cbar.set_ticklabels([f"{t:,}" for t in ticks])
    cbar.ax.tick_params(labelsize=8)
    cbar.set_label("电子数 (e-) · γ=0.42 显示拉伸", fontsize=8.5)

    x = np.arange(scene.shape[1])
    r0 = BRIGHT_STAR_ROW
    clip_log = lambda values: np.maximum(np.asarray(values, dtype=np.float64), 1.0)
    line_ideal, = ax_prof.plot(
        x, clip_log(result["ideal"][r0]), color="#6ec6ff", lw=1.6, label="理想（未截断）"
    )
    line_sat, = ax_prof.plot(
        x, clip_log(result["saturated"][r0]), color="#ffd166", lw=1.3, label="满阱饱和后"
    )
    line_final, = ax_prof.plot(
        x, clip_log(result["final"][r0]), color="#ff7b54", lw=1.0, alpha=0.95, label="最终读出"
    )
    ax_prof.axhline(params.full_well, color="#ff5252", ls="--", lw=1.1, alpha=0.9)
    ax_prof.text(2.5, params.full_well * 1.18, "满阱容量 FWC", color="#ff5252", fontsize=8.5, va="bottom")
    ax_prof.set_yscale("log")
    ax_prof.set_xlim(0, scene.shape[1] - 1)
    ax_prof.set_ylim(1.0, params.full_well * 5.0)
    ax_prof.grid(True, which="major", alpha=0.28, ls="--", lw=0.6)
    ax_prof.set_xlabel("列索引（左侧先读出 → 右侧后读出）", fontsize=9)
    ax_prof.set_ylabel("电子数 e-（对数）", fontsize=8.8, labelpad=2)
    ax_prof.set_title(f"亮星所在行（第 {r0} 行）的水平剖面", fontsize=10.5, pad=6)
    ax_prof.legend(loc="upper right", fontsize=8.2, framealpha=0.18)

    fig.suptitle(
        "CCD 基础仿真：拖动滑块，调出饱和、CTI 拖尾与噪声",
        fontsize=15, fontweight="bold", y=0.972,
    )
    metrics_text = fig.text(0.5, 0.938, "", ha="center", va="center", fontsize=9.6)

    def refresh(p: SimParams, r: dict, draw: bool = True) -> None:
        im_ideal.set_data(_display_ready(r["ideal"]))
        im_sat.set_data(_display_ready(r["saturated"]))
        im_cti.set_data(_display_ready(r["transferred"]))
        im_final.set_data(_display_ready(r["final"]))
        im_sat_edge.set_data(_saturation_overlay(r["collected"], p.full_well))
        line_ideal.set_ydata(clip_log(r["ideal"][r0]))
        line_sat.set_ydata(clip_log(r["saturated"][r0]))
        line_final.set_ydata(clip_log(r["final"][r0]))

        if r["sat_count"] > 0:
            sat_title = f"② 满阱饱和：{r['sat_count']} 个像元被截断（青框）"
        else:
            sat_title = "② 满阱饱和：未饱和（调高曝光试试）"
        cti_title = (
            f"③ CTI 电荷转移（ε = {p.cti:.4f}）"
            if p.cti > 0
            else "③ CTI 电荷转移（ε = 0，无拖尾）"
        )
        final_title = f"④ 最终读出（读出噪声 {p.read_noise:.0f} e-）"
        ax_ideal.set_title("① 理想光生电荷（无噪声）", fontsize=10.5, pad=6)
        ax_sat.set_title(sat_title, fontsize=10.5, pad=6)
        ax_cti.set_title(cti_title, fontsize=10.5, pad=6)
        ax_final.set_title(final_title, fontsize=10.5, pad=6)
        metrics_text.set_text(_summary_text(r, p))
        if draw:
            fig.canvas.draw_idle()

    refresh(params, result, draw=False)

    if interactive:
        from matplotlib.widgets import Slider

        ax_sl_exp = fig.add_axes([0.105, 0.108, 0.33, 0.022])
        ax_sl_cti = fig.add_axes([0.61, 0.108, 0.31, 0.022])
        ax_sl_rn = fig.add_axes([0.105, 0.052, 0.33, 0.022])
        ax_sl_dark = fig.add_axes([0.61, 0.052, 0.31, 0.022])

        sl_exp = Slider(ax_sl_exp, "曝光时间 (s)", 0.2, 4.0, valinit=params.exposure, valfmt="%.2f")
        sl_cti = Slider(ax_sl_cti, "CTI 电荷转移低效 ε", 0.0, 0.08, valinit=params.cti, valfmt="%.4f")
        sl_rn = Slider(ax_sl_rn, "读出噪声 RMS (e-)", 0.0, 150.0, valinit=params.read_noise, valfmt="%.0f")
        sl_dark = Slider(ax_sl_dark, "暗电流 (e-/像元)", 0.0, 2000.0, valinit=params.dark_current, valfmt="%.0f")

        for slider in (sl_exp, sl_cti, sl_rn, sl_dark):
            slider.label.set_fontsize(9)
            slider.valtext.set_fontsize(9)
            slider.valtext.set_color("#1f4e79")
            if hasattr(slider, "vline"):
                slider.vline.set_visible(False)

        def on_change(_value) -> None:
            current = replace(
                params,
                exposure=round(float(sl_exp.val), 2),
                cti=round(float(sl_cti.val), 4),
                read_noise=round(float(sl_rn.val), 0),
                dark_current=round(float(sl_dark.val), 0),
            )
            fresh = simulate(scene, current)
            refresh(current, fresh, draw=False)
            fig.canvas.draw_idle()
            # 让下一个事件循环重绘，拖动时更顺滑

        for slider in (sl_exp, sl_cti, sl_rn, sl_dark):
            slider.on_changed(on_change)

        fig._ccd_widgets = [sl_exp, sl_cti, sl_rn, sl_dark]
        fig.text(
            0.5, 0.012,
            "试试：曝光 → 3.0 看饱和 ｜ CTI → 0.05 看拖尾（演示值已放大）｜ 读出噪声 → 120 看噪声",
            ha="center", va="bottom", fontsize=8.6, color="#6b6358",
        )

    return fig


# ---- 批处理模式 -----------------------------------------------------------------

DEMO_SCENARIOS = [
    ("① 理想基线｜无饱和 · 无 CTI · 无噪声", dict(exposure=1.0, cti=0.0, read_noise=0.0, dark_current=0.0, noise=False)),
    ("② 饱和｜曝光 4.0 s，亮星核心被截断", dict(exposure=4.0, cti=0.0, read_noise=0.0, dark_current=0.0, noise=False)),
    ("③ CTI 拖尾｜ε = 0.06（演示放大）", dict(exposure=1.0, cti=0.06, read_noise=0.0, dark_current=0.0, noise=False)),
    ("④ 噪声｜读出噪声 150 e- + 暗流 200 e-", dict(exposure=1.0, cti=0.0, read_noise=150.0, dark_current=200.0, noise=True)),
]


def build_demo_figure(base: SimParams):
    """构建 2×2 典型现象对照图。"""
    import matplotlib.pyplot as plt
    from matplotlib.colors import PowerNorm
    from matplotlib.gridspec import GridSpec

    _setup_chinese_font(plt)
    scene = make_scene()

    base_cmap = plt.get_cmap("magma")
    low_color = base_cmap(0.0)
    cmap = base_cmap.with_extremes(bad=low_color, under=low_color)
    norm = PowerNorm(gamma=DISPLAY_GAMMA, vmin=0.0, vmax=base.full_well * 1.5)

    fig = plt.figure(figsize=(12.8, 9.0), dpi=100)
    try:
        fig.canvas.manager.set_window_title("CCD 基础仿真 · 四种典型现象")
    except Exception:
        pass
    gs = GridSpec(
        2, 3,
        figure=fig,
        width_ratios=[1.0, 1.0, 0.045],
        height_ratios=[1.0, 1.0],
        left=0.045, right=0.925, top=0.875, bottom=0.085,
        wspace=0.13, hspace=0.30,
    )
    axes = [fig.add_subplot(gs[0, 0]), fig.add_subplot(gs[0, 1]),
            fig.add_subplot(gs[1, 0]), fig.add_subplot(gs[1, 1])]
    cax = fig.add_subplot(gs[:, 2])

    im = None
    for ax, (title, overrides) in zip(axes, DEMO_SCENARIOS):
        p = replace(base, **overrides)
        r = simulate(scene, p)
        im = ax.imshow(_display_ready(r["final"]), cmap=cmap, norm=norm,
                       interpolation="nearest", aspect="equal")
        ax.imshow(_saturation_overlay(r["collected"], p.full_well),
                  interpolation="nearest", aspect="equal")
        ax.set_xticks([])
        ax.set_yticks([])
        extra = ""
        if p.cti > 0:
            keep = r["peak_transferred"] / max(r["ideal"].max(), 1e-9) * 100.0
            extra = f"  ·  峰值降至 {keep:.0f}%，右侧出现拖尾"
        elif p.noise and p.read_noise >= 100:
            extra = "  ·  暗部出现明显颗粒"
        elif r["sat_count"] > 0:
            extra = f"  ·  饱和像元 {r['sat_count']} 个"
        ax.set_title(title + extra, fontsize=10.5, pad=7)

    cbar = fig.colorbar(im, cax=cax)
    ticks = [t for t in (0, 100, 1000, 5000, 20000, 30000) if t <= norm.vmax]
    cbar.set_ticks(ticks)
    cbar.set_ticklabels([f"{t:,}" for t in ticks])
    cbar.ax.tick_params(labelsize=8)
    cbar.set_label("电子数 (e-) · γ=0.42 显示拉伸", fontsize=8.5)

    fig.suptitle("CCD 基础仿真 · 四种典型画面", fontsize=16, fontweight="bold", y=0.958)
    fig.text(
        0.5, 0.925,
        "所有图像共用同一色标（0 – 1.5×满阱）；青色描边 = 达到满阱的像元；CTI 拖尾出现在亮像元右侧",
        ha="center", va="center", fontsize=9.6, color="#4a4a4a",
    )
    fig.text(
        0.5, 0.028,
        "散粒噪声默认开启 · 用交互模式可同时叠加这几种效应：python simulate_ccd.py",
        ha="center", va="center", fontsize=9, color="#6b6358",
    )
    return fig


def save_snapshot(out_path: Path, params: SimParams) -> None:
    import matplotlib.pyplot as plt

    result = simulate(make_scene(), params)
    _console_summary(result, params)
    fig = build_analysis_figure(params, interactive=False)
    fig.savefig(out_path, dpi=140)
    plt.close(fig)


def save_demo(out_path: Path, base: SimParams) -> None:
    import matplotlib.pyplot as plt

    scene = make_scene()
    for title, overrides in DEMO_SCENARIOS:
        p = replace(base, **overrides)
        r = simulate(scene, p)
        print(f"[demo] {title} | sat_pixels={r['sat_count']} peak_final={r['peak_final']:.0f}e-")
    fig = build_demo_figure(base)
    fig.savefig(out_path, dpi=140)
    plt.close(fig)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="CCD 基础仿真：饱和 / CTI 拖尾 / 噪声（交互滑块 + 批处理出图）"
    )
    parser.add_argument("--demo", action="store_true", help="生成 4 种典型现象的对照图（不弹窗）")
    parser.add_argument("--out", type=str, default=None, help="保存分析图到指定 png 路径（不弹窗）")
    parser.add_argument("--exposure", type=float, default=1.0, help="曝光时间 s（默认 1.0）")
    parser.add_argument("--cti", type=float, default=0.0015, help="电荷转移低效 ε（默认 0.0015，演示已放大）")
    parser.add_argument("--read-noise", type=float, default=20.0, help="读出噪声 RMS e-（默认 20）")
    parser.add_argument("--dark", type=float, default=50.0, help="暗电流 e-/像元（默认 50）")
    parser.add_argument("--seed", type=int, default=42, help="随机种子（默认 42）")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    base = SimParams(
        exposure=args.exposure,
        cti=args.cti,
        read_noise=args.read_noise,
        dark_current=args.dark,
        seed=args.seed,
    )

    if args.demo:
        out = Path(args.out) if args.out else Path(__file__).with_name("simulation_demo.png")
        os.environ.setdefault("MPLBACKEND", "Agg")
        save_demo(out, base)
        print(f"[saved] {out}")
        return 0

    if args.out:
        out = Path(args.out)
        os.environ.setdefault("MPLBACKEND", "Agg")
        save_snapshot(out, base)
        print(f"[saved] {out}")
        return 0

    import matplotlib
    import matplotlib.pyplot as plt

    backend = matplotlib.get_backend().lower()
    if backend in {"agg", "pdf", "ps", "svg", "pgf", "cairo", "template"}:
        out = Path(__file__).with_name("simulation_snapshot.png")
        save_snapshot(out, base)
        print(f"[warn] 当前 matplotlib 后端为 '{matplotlib.get_backend()}'，无法弹出交互窗口。")
        print(f"       已保存静态分析图到: {out}")
        print("       安装带 GUI 的标准 Python，或用 --out 指定输出路径。")
        return 0

    build_analysis_figure(base, interactive=True)
    print("[interactive] 拖动窗口底部滑块调参；关闭窗口退出。")
    plt.show()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
