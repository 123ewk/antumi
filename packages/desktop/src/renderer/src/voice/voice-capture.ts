import { downsampleTo16k, VOICE_SAMPLE_RATE } from './wav-encoder'
import { VAD_FRAME_SAMPLES } from './voice-vad'

export type AudioCaptureHandle = {
  stop(): Promise<void>
}

export type AudioCaptureCallbacks = {
  deviceId?: string
  onFrame: (frame: Float32Array) => void
  onEnded?: () => void
}

// Same-origin static worklet path (served from public/ so strict script-src 'self' CSP stays intact).
const WORKLET_URL = './voice-capture-worklet.js'

export async function startMicrophoneCapture(options: AudioCaptureCallbacks): Promise<AudioCaptureHandle> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('microphone-unsupported')
  }
  const constraints: MediaStreamConstraints = {
    audio: {
      ...(options.deviceId ? { deviceId: { exact: options.deviceId } } : {}),
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true
    },
    video: false
  }
  const stream = await navigator.mediaDevices.getUserMedia(constraints)
  const track = stream.getAudioTracks()[0]
  const onTrackEnded = () => options.onEnded?.()
  track?.addEventListener('ended', onTrackEnded)

  // Prefer 16 kHz directly, but fall back to the device native rate if macOS Bluetooth
  // or Linux PulseAudio/PipeWire rejects an explicit AudioContext sampleRate.
  let context: AudioContext
  try {
    context = new AudioContext({ sampleRate: VOICE_SAMPLE_RATE })
  } catch {
    context = new AudioContext()
  }
  if (context.state === 'suspended') {
    await context.resume().catch(() => {})
  }
  const source = context.createMediaStreamSource(stream)
  let workletNode: AudioWorkletNode | null = null
  let sink: GainNode | null = null

  try {
    if (context.audioWorklet) {
      await context.audioWorklet.addModule(WORKLET_URL)
      workletNode = new AudioWorkletNode(context, 'antumi-voice-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1
      })
      workletNode.port.onmessage = (event: MessageEvent<unknown>) => {
        if (event.data instanceof Float32Array) {
          options.onFrame(event.data)
        }
      }
      // Keep the graph active with zero gain so the microphone never loops back to speakers.
      sink = context.createGain()
      sink.gain.value = 0
      source.connect(workletNode)
      workletNode.connect(sink)
      sink.connect(context.destination)
    } else {
      throw new Error('audioworklet-unavailable')
    }
  } catch (error) {
    // Fallback when AudioWorklet cannot load in an older/restricted host.
    if (error instanceof Error && error.message !== 'audioworklet-unavailable') {
      // Only fall back to ScriptProcessor if addModule failed; preserve permission/hardware errors.
    }
    const processor = context.createScriptProcessor(2048, 1, 1)
    let pending = new Float32Array(0)
    processor.onaudioprocess = (audioEvent) => {
      const channel = audioEvent.inputBuffer.getChannelData(0)
      const resampled = downsampleTo16k(channel, context.sampleRate)
      const merged = new Float32Array(pending.length + resampled.length)
      merged.set(pending, 0)
      merged.set(resampled, pending.length)
      let offset = 0
      while (offset + VAD_FRAME_SAMPLES <= merged.length) {
        options.onFrame(merged.slice(offset, offset + VAD_FRAME_SAMPLES))
        offset += VAD_FRAME_SAMPLES
      }
      pending = merged.slice(offset)
    }
    sink = context.createGain()
    sink.gain.value = 0
    source.connect(processor)
    processor.connect(sink)
    sink.connect(context.destination)
    return {
      async stop() {
        track?.removeEventListener('ended', onTrackEnded)
        processor.disconnect()
        source.disconnect()
        sink?.disconnect()
        for (const t of stream.getTracks()) t.stop()
        await context.close().catch(() => {})
      }
    }
  }

  return {
    async stop() {
      track?.removeEventListener('ended', onTrackEnded)
      if (workletNode) {
        workletNode.port.onmessage = null
        workletNode.disconnect()
      }
      source.disconnect()
      sink?.disconnect()
      for (const t of stream.getTracks()) t.stop()
      await context.close().catch(() => {})
    }
  }
}
