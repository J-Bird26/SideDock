/* exported toPng */
// Scale a data: image to a square PNG of `size` pixels, keeping its shape.
function toPng(src, size) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onerror = () => resolve('');
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = c.height = size;
      const w = img.naturalWidth || size;
      const h = img.naturalHeight || size;
      const k = size / Math.max(w, h);
      const g = c.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, (size - w * k) / 2, (size - h * k) / 2, w * k, h * k);
      resolve(c.toDataURL('image/png'));
    };
    img.src = src;
  });
}
