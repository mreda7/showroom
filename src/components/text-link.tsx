import { cn } from 'cn'
import { Link, type LinkProps } from 'react-router'

/** Secondary link, alone on its line under the main button. */
export function TextLink({ className, ...props }: LinkProps) {
  return (
    <Link
      className={cn(
        'mx-auto mt-3 block w-fit rounded-md px-3 py-3 text-center text-sm text-muted-foreground underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring',
        className,
      )}
      {...props}
    />
  )
}
