/**
 * Chart images made in the browser (T44, ADR-030): the chart's SVG drawing is
 * painted onto a canvas and saved as PNG. Nothing is sent over the network.
 */

/** Pixels per drawn pixel, so a saved image stays sharp on paper and in slides. */
export const IMAGE_SCALE = 2;

const MAX_NAME_LENGTH = 100;

/**
 * A file name for a chart image: characters that file systems refuse are
 * replaced with spaces, the name is shortened, and an empty name falls back
 * to "차트".
 */
export function imageFileName(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .slice(0, MAX_NAME_LENGTH)
    .trim();
  return `${cleaned || "차트"}.png`;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("차트 그림을 읽지 못했습니다."));
    image.src = url;
  });
}

/**
 * Paints an SVG document of the given size onto a canvas over a solid
 * background (a PNG with a transparent background is hard to read on dark
 * slides) and returns it as a PNG file.
 */
export async function svgToPng(
  svg: string,
  width: number,
  height: number,
  {
    scale = IMAGE_SCALE,
    background = "#ffffff",
  }: { scale?: number; background?: string } = {},
): Promise<Blob> {
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
  try {
    const image = await loadImage(url);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext("2d");
    if (context === null) {
      throw new Error("이 브라우저에서는 이미지를 만들 수 없습니다.");
    }
    context.fillStyle = background;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error("이미지를 만들지 못했습니다."))),
        "image/png",
      ),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Hands a file made in the browser to the browser's download. */
export function saveFile(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  // Revoked after the click has been handled, not before it starts.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
