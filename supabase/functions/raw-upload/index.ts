// Supabase Edge Function: a signed-in user sends the raw bytes of a vehicle photo. See upload.ts.
import { createClient } from 'npm:@supabase/supabase-js@2.120.0'

import { handleUpload, type Store } from './upload.ts'

const BUCKET = 'raw-uploads'

// The service role ignores RLS: the client has no write access to the bucket.
const admin = createClient(
  Deno.env.get('SUPABASE_URL') ?? '',
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  { auth: { persistSession: false, autoRefreshToken: false } },
)

interface CountsRow {
  photo_exists: boolean
  draft_photos: number
  recent_uploads: number
}

const store: Store = {
  async findUser(token) {
    const { data, error } = await admin.auth.getUser(token)
    return error ? null : (data.user?.id ?? null)
  },
  async countUploads(userId, draftId, photoId) {
    const { data, error } = await admin
      .rpc('raw_upload_counts', { owner: userId, draft: draftId, photo: photoId })
      .single<CountsRow>()
    if (error) throw error
    return {
      photoExists: data.photo_exists,
      draftPhotos: data.draft_photos,
      recentUploads: data.recent_uploads,
    }
  },
  async savePhoto(path, bytes, type) {
    const { error } = await admin.storage
      .from(BUCKET)
      .upload(path, bytes, { contentType: type, upsert: true })
    if (error) throw error
  },
}

Deno.serve((request) => handleUpload(request, store))
