// Runs in a blank page. Compares each text's color with the pixels behind it, from a picture of
// the app taken with its text hidden, so images and layered surfaces count as they look.
globalThis.t3AuditContrast = async ({ png, texts }) => {
  const image = new Image();
  image.src = `data:image/png;base64,${png}`;
  await image.decode();
  const canvas = new OffscreenCanvas(image.width, image.height);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(image, 0, 0);
  const swatch = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
  const channel = (value) => {
    const part = value / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  };
  const luminance = (r, g, b) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  return texts.map(({ color, x, y, width, height }) => {
    const left = Math.max(0, Math.floor(x));
    const top = Math.max(0, Math.floor(y));
    const right = Math.min(image.width, Math.ceil(x + width));
    const bottom = Math.min(image.height, Math.ceil(y + height));
    if (right <= left || bottom <= top) return null;
    const { data } = context.getImageData(left, top, right - left, bottom - top);
    // Canvas resolves any CSS color, including oklch.
    swatch.clearRect(0, 0, 1, 1);
    swatch.fillStyle = color;
    swatch.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = swatch.getImageData(0, 0, 1, 1).data;
    const alpha = a / 255;
    const ratios = [];
    const step = Math.max(1, Math.floor(data.length / 4 / 400)) * 4;
    for (let at = 0; at < data.length; at += step) {
      const over = (front, back) => front * alpha + back * (1 - alpha);
      const back = luminance(data[at], data[at + 1], data[at + 2]);
      const front = luminance(over(r, data[at]), over(g, data[at + 1]), over(b, data[at + 2]));
      ratios.push((Math.max(front, back) + 0.05) / (Math.min(front, back) + 0.05));
    }
    ratios.sort((one, other) => one - other);
    // The hardest tenth to read, so one stray pixel does not decide.
    return Math.round(ratios[Math.floor(ratios.length / 10)] * 100) / 100;
  });
};
