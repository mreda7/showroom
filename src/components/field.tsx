import { useId, type ComponentProps } from 'react'

import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

interface FieldProps extends Omit<ComponentProps<typeof Input>, 'id'> {
  label: string
  /** Replaced by the error. */
  hint?: string
  error?: string
}

export function Field({ label, hint, error, ...input }: FieldProps) {
  const id = useId()
  const description = error ?? hint

  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        aria-invalid={Boolean(error)}
        aria-describedby={description ? `${id}-description` : undefined}
        {...input}
      />
      {description && (
        <p
          id={`${id}-description`}
          className={error ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}
        >
          {description}
        </p>
      )}
    </div>
  )
}

/** The same field wherever the application asks for an address. */
export function EmailField(props: Pick<FieldProps, 'error'>) {
  return (
    <Field
      label="Email"
      name="email"
      type="email"
      autoComplete="email"
      autoCapitalize="none"
      spellCheck={false}
      {...props}
    />
  )
}
