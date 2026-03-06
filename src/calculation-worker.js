import { calculateAllMethods } from './calculator.js'

self.onmessage = async event => {
  const { type, requestId, points, params } = event.data || {}
  if (type !== 'calculate') return

  try {
    const methods = await calculateAllMethods(points, params)
    for (const method of methods) {
      self.postMessage({
        type: 'progress',
        requestId,
        message: method.progress,
      })

      const result = method.run()
      self.postMessage({
        type: 'result',
        requestId,
        result,
      })

      // Yield between methods so the main thread can render incremental progress.
      await new Promise(resolve => setTimeout(resolve, 0))
    }

    self.postMessage({
      type: 'done',
      requestId,
    })
  } catch (error) {
    self.postMessage({
      type: 'error',
      requestId,
      message: error instanceof Error ? error.message : 'Unknown worker error',
    })
  }
}
