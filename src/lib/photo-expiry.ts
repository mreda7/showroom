/**
 * True once the photos of a vehicle expired: from `photosExpireAt` included, as the storage policies
 * decide. A vehicle without an expiry keeps its photos.
 */
export function isPhotoExpired(photosExpireAt: string | null, now: Date): boolean {
  return photosExpireAt !== null && new Date(photosExpireAt).getTime() <= now.getTime()
}
