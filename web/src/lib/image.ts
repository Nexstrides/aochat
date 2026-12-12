const SIZE = 128;

/** Crop a picture to a square and shrink it, so it can be stored with the account. */
export async function squareIcon(file: File): Promise<string> {
  if (!/^image\/(png|jpeg|webp|gif|bmp|avif|svg\+xml|x-icon|vnd\.microsoft\.icon)$/.test(file.type)) throw new Error('Choose a picture file.');
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode().catch(() => {
      throw new Error('This picture could not be read.');
    });
    // Vector images without a size of their own report zero.
    const width = img.naturalWidth || SIZE;
    const height = img.naturalHeight || SIZE;
    const side = Math.min(width, height);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = SIZE;
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, (width - side) / 2, (height - side) / 2, side, side, 0, 0, SIZE, SIZE);
    return canvas.toDataURL('image/png');
  } finally {
    URL.revokeObjectURL(url);
  }
}
