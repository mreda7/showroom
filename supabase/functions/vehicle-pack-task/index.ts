// Supabase Edge Function: the database calls it once for each task of a vehicle pack. See runner.ts.
// supabase/config.jsonc: verify_jwt false, the function checks its own secret instead.
import { createClient } from 'npm:@supabase/supabase-js@2.120.0'

import { chooseImageProcessor } from './image-provider.ts'
import { chooseListingWriter } from './listing-provider.ts'
import { handleTask, type Deps, type Outcome, type Specs, type Task } from './runner.ts'

declare const EdgeRuntime: { waitUntil(work: Promise<unknown>): void }

const RAW = 'raw-uploads'
const OUTPUTS = 'showroom-outputs'
const LOGOS = 'garage-logos'

// The service role reads the uploads, writes the outputs and runs the functions of the tasks.
const admin = createClient(
  Deno.env.get('SUPABASE_URL') ?? '',
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  { auth: { persistSession: false, autoRefreshToken: false } },
)

interface ClaimRow {
  id: string
  vehicle_id: string
  user_id: string
  kind: Task['kind']
  position: number | null
  source_path: string | null
  title: string | null
  specs: Partial<Specs>
  showroom_preset: Task['preset']
  mask_plate: boolean
  garage_name: string | null
  garage_phone: string | null
  body_style: string | null
  color: string | null
}

const store: Deps['store'] = {
  async claim(taskId) {
    const { data, error } = await admin
      .rpc('claim_vehicle_task', { task: taskId })
      .maybeSingle<ClaimRow>()
    if (error) throw error
    if (!data) return null
    const { specs } = data
    return {
      id: data.id,
      vehicleId: data.vehicle_id,
      owner: data.user_id,
      kind: data.kind,
      position: data.position,
      sourcePath: data.source_path,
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
      garageName: data.garage_name,
      garagePhone: data.garage_phone,
      bodyStyle: data.body_style,
      color: data.color,
    }
  },
  async download(path) {
    const { data, error } = await admin.storage.from(RAW).download(path)
    if (error) throw error
    return new Uint8Array(await data.arrayBuffer())
  },
  async logo(owner) {
    const { data, error } = await admin
      .from('garage_profiles')
      .select('logo_path')
      .eq('user_id', owner)
      .maybeSingle<{ logo_path: string | null }>()
    if (error) throw error
    if (!data?.logo_path) return null
    // A logo that cannot be read is like a logo that cannot be decoded: the name is drawn.
    const file = await admin.storage.from(LOGOS).download(data.logo_path)
    if (file.error) return null
    return new Uint8Array(await file.data.arrayBuffer())
  },
  async upload(path, image) {
    const { error } = await admin.storage
      .from(OUTPUTS)
      .upload(path, image, { contentType: 'image/jpeg', upsert: true })
    if (error) throw error
  },
  async remove(path) {
    const { error } = await admin.storage.from(OUTPUTS).remove([path])
    if (error) throw error
  },
  async removeOutputs(owner, vehicleId) {
    const folder = `${owner}/${vehicleId}`
    // At most 6 photos per pack.
    const { data, error } = await admin.storage.from(OUTPUTS).list(folder, { limit: 100 })
    if (error) throw error
    if (data.length === 0) return
    const removed = await admin.storage
      .from(OUTPUTS)
      .remove(data.map(({ name }) => `${folder}/${name}`))
    if (removed.error) throw removed.error
  },
  async complete(taskId, result) {
    const { data, error } = await admin.rpc('complete_vehicle_task', {
      task: taskId,
      succeeded: result.succeeded,
      output_path: result.outputPath,
      ad_copy: result.adCopy,
      usage: result.usage,
      attempts: result.attempts,
    })
    if (error) throw error
    return data as Outcome
  },
}

const get = (name: string) => Deno.env.get(name)

Deno.serve((request) =>
  handleTask(request, {
    store,
    providers: (task) => {
      const context = { notes: task.specs.notes, position: task.position }
      return {
        image: chooseImageProcessor(get, context),
        listing: chooseListingWriter(get, context),
      }
    },
    secret: Deno.env.get('VEHICLE_PACK_TASK_SECRET') ?? '',
    waitUntil: (work) => EdgeRuntime.waitUntil(work),
  }),
)
