/** Shown when the video worker has not reported in: uploads and links stay queued until it runs again. */
export function WorkerWarning() {
  return <div className="worker-warning" role="alert">
    <b>El procesador de videos no está en marcha.</b>
    <span>Las importaciones, transcripciones, clips y renders quedan en cola hasta que se inicie. Haz doble clic en «Iniciar Clip IA» (abre solo lo que falte).</span>
  </div>;
}
