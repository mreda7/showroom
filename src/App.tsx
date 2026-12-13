import { Button } from '@/components/ui/button'

export default function App() {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-6 p-6">
      <h1 className="text-3xl font-semibold">ShowroomFlash</h1>
      <Button onClick={() => window.location.reload()}>Recharger la page</Button>
    </main>
  )
}
