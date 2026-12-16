// Supabase Edge Function: a signed-in user deletes one of their vehicles and its files. See delete.ts.
import { createClient } from 'npm:@supabase/supabase-js@2.120.0'

import { handleDelete, type Store, type Vehicle } from './delete.ts'

// The service role ignores RLS: clients can neither delete a vehicle nor remove its files.
const admin = createClient(
  Deno.env.get('SUPABASE_URL') ?? '',
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  { auth: { persistSession: false, autoRefreshToken: false } },
)

interface VehicleRow {
  status: Vehicle['status']
  original_photos: string[]
  idempotency_key: string
}

const store: Store = {
  async findUser(token) {
    const { data, error } = await admin.auth.getUser(token)
    return error ? null : (data.user?.id ?? null)
  },
  async findVehicle(userId, vehicleId) {
    const { data, error } = await admin
      .from('vehicles')
      .select('status, original_photos, idempotency_key')
      .eq('user_id', userId)
      .eq('id', vehicleId)
      .maybeSingle<VehicleRow>()
    if (error) throw error
    if (!data) return null
    return {
      status: data.status,
      originalPhotos: data.original_photos,
      draftId: data.idempotency_key,
    }
  },
  async sharedPhotos(userId, vehicleId, paths) {
    const { data, error } = await admin
      .from('vehicles')
      .select('original_photos')
      .eq('user_id', userId)
      .neq('id', vehicleId)
      .overlaps('original_photos', paths)
      .returns<{ original_photos: string[] }[]>()
    if (error) throw error
    const listed = new Set(data.flatMap((row) => row.original_photos))
    return paths.filter((path) => listed.has(path))
  },
  async listOutputs(folder) {
    // A vehicle has at most 6 outputs: more than this is not one of its folders.
    const { data, error } = await admin.storage
      .from('showroom-outputs')
      .list(folder, { limit: 100 })
    if (error) throw error
    // Folders have no id: only the objects count.
    return data.filter((object) => object.id !== null).map(({ name }) => `${folder}/${name}`)
  },
  async remove(bucket, paths) {
    const { error } = await admin.storage.from(bucket).remove(paths)
    if (error) throw error
  },
  async deletePrefill(userId, draftId) {
    const { error } = await admin
      .from('vehicle_prefills')
      .delete()
      .eq('user_id', userId)
      .eq('draft_id', draftId)
    if (error) throw error
  },
  async deleteVehicle(userId, vehicleId) {
    const { data, error } = await admin
      .from('vehicles')
      .delete()
      .eq('id', vehicleId)
      .eq('user_id', userId)
      .neq('status', 'processing')
      .select('id')
    if (error) throw error
    return data.length === 1
  },
}

Deno.serve((request) => handleDelete(request, store))
