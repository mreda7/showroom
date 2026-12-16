// Supabase Edge Function: a verified user starts the generation of a vehicle pack. See start.ts.
import { createClient } from 'npm:@supabase/supabase-js@2.120.0'

import { handleStart, Refused, type Specs, type Store, type Vehicle } from './start.ts'

const BUCKET = 'raw-uploads'

// The service role ignores RLS: clients cannot write the vehicles.
const admin = createClient(
  Deno.env.get('SUPABASE_URL') ?? '',
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  { auth: { persistSession: false, autoRefreshToken: false } },
)

interface VehicleRow {
  id: string
  status: Vehicle['status']
  created_at: string
  title: string | null
  specs: Partial<Specs>
  showroom_preset: Vehicle['preset']
  mask_plate: boolean
  original_photos: string[]
}

const COLUMNS = 'id, status, created_at, title, specs, showroom_preset, mask_plate, original_photos'

const store: Store = {
  async findUser(token) {
    const { data, error } = await admin.auth.getUser(token)
    return error ? null : (data.user?.id ?? null)
  },
  async isVerified(userId) {
    const { data, error } = await admin.auth.admin.getUserById(userId)
    if (error) throw error
    return Boolean(data.user.email_confirmed_at)
  },
  async findByKey(userId, key) {
    const { data, error } = await admin
      .from('vehicles')
      .select('id, status')
      .eq('user_id', userId)
      .eq('idempotency_key', key)
      .maybeSingle<{ id: string; status: Vehicle['status'] }>()
    if (error) throw error
    return data
  },
  async findVehicle(userId, vehicleId) {
    const { data, error } = await admin
      .from('vehicles')
      .select(COLUMNS)
      .eq('user_id', userId)
      .eq('id', vehicleId)
      .maybeSingle<VehicleRow>()
    if (error) throw error
    if (!data) return null
    const { specs } = data
    return {
      id: data.id,
      status: data.status,
      createdAt: new Date(data.created_at),
      title: data.title,
      specs: {
        year: specs.year ?? null,
        mileage: specs.mileage ?? null,
        fuel_gearbox: specs.fuel_gearbox ?? null,
        price: specs.price ?? null,
        notes: specs.notes ?? null,
      },
      preset: data.showroom_preset,
      maskPlate: data.mask_plate,
      photos: data.original_photos,
    }
  },
  async workerConfigured() {
    const { data, error } = await admin.rpc('vehicle_pack_worker_configured')
    if (error) throw error
    return data === true
  },
  async recentFailures(userId) {
    const { count, error } = await admin
      .from('vehicles')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('status', 'failed')
      .gt('created_at', new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString())
    if (error) throw error
    return count ?? 0
  },
  async listDraft(userId, draftId) {
    const folder = `${userId}/${draftId}`
    // A draft holds at most a few photos: more than this fails the comparison anyway.
    const { data, error } = await admin.storage.from(BUCKET).list(folder, { limit: 100 })
    if (error) throw error
    // Folders have no id: only the objects count.
    return data.filter((object) => object.id !== null).map(({ name }) => `${folder}/${name}`)
  },
  async credits(userId) {
    const { data, error } = await admin
      .from('credit_balances')
      .select('balance, subscription, purchase')
      .eq('user_id', userId)
      .maybeSingle<{ balance: number; subscription: number; purchase: number }>()
    if (error) throw error
    if (!data) return { balance: 0, paid: false }
    return { balance: data.balance, paid: data.subscription > 0 || data.purchase > 0 }
  },
  async start(userId, key, pack) {
    const { data, error } = await admin
      .rpc('start_vehicle_pack', {
        owner_id: userId,
        key,
        title: pack.title,
        specs: pack.specs,
        preset: pack.preset,
        mask: pack.maskPlate,
        photos: pack.photos,
      })
      .single<{ id: string; status: Vehicle['status'] }>()
    if (error?.message === 'no_credit' || error?.message === 'photo_limit') {
      throw new Refused(error.message)
    }
    if (error) throw error
    return { id: data.id, status: data.status }
  },
}

Deno.serve((request) => handleStart(request, store, (name) => Deno.env.get(name)))
