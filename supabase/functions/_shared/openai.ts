// One structured-output call to OpenAI, through the Responses API:
// https://platform.openai.com/docs/api-reference/responses. Used by the pre-fill, the listing and the
// plate checks. The request is never stored by the provider (`store: false`).

const ENDPOINT = 'https://api.openai.com/v1/responses'

export interface StructuredRequest {
  apiKey: string
  model: string
  /** The system message: never any user text. */
  instructions: string
  /** The parts of the user message: `input_text`, `input_image`. */
  content: object[]
  /** The name and the strict JSON schema of the answer. */
  name: string
  schema: object
  signal: AbortSignal
  /** Cuts the call earlier than `signal`. */
  timeoutMs?: number
}

export interface StructuredAnswer {
  /** The parsed JSON of the answer: untrusted, the caller checks it. */
  output: unknown
  usage: { input_tokens: number; output_tokens: number }
}

interface ResponseBody {
  output?: { type: string; content?: { type: string; text?: string }[] }[]
  usage?: { input_tokens?: number; output_tokens?: number }
}

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000))
  }
  return btoa(binary)
}

/** A photo sent inline, never as a URL. */
export function inlineImage(bytes: Uint8Array, type: string, detail: 'low' | 'high' | 'auto') {
  return { type: 'input_image', image_url: `data:${type};base64,${toBase64(bytes)}`, detail }
}

/** Throws an `Error` whose message is a code (`openai_status_500`, `openai_no_text`, …), never a body. */
export async function structuredOutput(request: StructuredRequest): Promise<StructuredAnswer> {
  const { apiKey, model, instructions, content, name, schema, timeoutMs } = request
  const signal =
    timeoutMs === undefined
      ? request.signal
      : AbortSignal.any([request.signal, AbortSignal.timeout(timeoutMs)])
  const response = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      model,
      store: false,
      reasoning: { effort: 'minimal' },
      instructions,
      input: [{ role: 'user', content }],
      text: { format: { type: 'json_schema', name, strict: true, schema } },
    }),
  })
  // The body of an error may repeat the request: it is never read.
  if (!response.ok) throw new Error(`openai_status_${response.status}`)

  const body = (await response.json()) as ResponseBody
  const text = body.output
    ?.find((item) => item.type === 'message')
    ?.content?.find((part) => part.type === 'output_text')?.text
  if (text === undefined) throw new Error('openai_no_text')
  let output: unknown
  try {
    output = JSON.parse(text)
  } catch {
    throw new Error('openai_invalid_json')
  }
  return {
    output,
    usage: {
      input_tokens: body.usage?.input_tokens ?? 0,
      output_tokens: body.usage?.output_tokens ?? 0,
    },
  }
}
