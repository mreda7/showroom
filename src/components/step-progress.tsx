import { cn } from 'cn'

/** The progress of a journey in steps: one segment per step, the done ones lit. */
export function StepProgress({ step, of }: { step: number; of: number }) {
  return (
    <div className="flex gap-2">
      <span className="sr-only">{`Étape ${step} sur ${of}`}</span>
      {Array.from({ length: of }, (_, index) => (
        <span
          key={index}
          aria-hidden
          className={cn('h-1.5 flex-1 rounded-full', index < step ? 'bg-primary' : 'bg-input')}
        />
      ))}
    </div>
  )
}
