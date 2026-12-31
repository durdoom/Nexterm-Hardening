import { useMemo } from "react";

const buildTile = (label) => {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    canvas.width = 320;
    canvas.height = 220;
    ctx.translate(160, 110);
    ctx.rotate(-Math.PI / 9);
    ctx.font = "600 13px Inter, sans-serif";
    ctx.fillStyle = "rgba(128,128,128,0.28)";
    ctx.textAlign = "center";
    ctx.fillText(label, 0, 0);
    ctx.font = "500 11px Inter, sans-serif";
    ctx.fillText(new Date().toLocaleString(), 0, 18);
    return canvas.toDataURL("image/png");
};

export const WatermarkOverlay = ({ enabled, label }) => {
    const tile = useMemo(() => (enabled && label ? buildTile(label) : null), [enabled, label]);
    if (!enabled || !tile) return null;
    return (
        <div aria-hidden style={{
            position: "absolute", inset: 0, zIndex: 5, pointerEvents: "none",
            backgroundImage: `url(${tile})`, backgroundRepeat: "repeat",
        }} />
    );
};
