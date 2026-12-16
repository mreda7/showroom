/** The name of the ZIP of all the photos of a pack. */
export const ZIP_NAME = 'showroomflash-photos.zip'

/** The name of a photo of the pack, numbered from 1 in the order of the user. */
export const photoFileName = (number: number) => `showroomflash-${number}.jpg`

/**
 * The photos in one ZIP, numbered in their order. Stored without compression: a JPEG barely shrinks.
 * Synchronous, without a worker, which the CSP does not allow; the module loads only when asked.
 */
export async function zipPhotos(photos: Uint8Array[]): Promise<Uint8Array> {
  const { zipSync } = await import('fflate')
  return zipSync(
    Object.fromEntries(photos.map((photo, index) => [photoFileName(index + 1), photo])),
    { level: 0 },
  )
}
