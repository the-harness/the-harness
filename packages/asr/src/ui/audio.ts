const TARGET_SAMPLE_RATE = 16_000;
const CHUNK_SAMPLES = 1_920; // 120ms at 16 kHz

const WORKLET_SOURCE = `
class PcmCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      this.port.postMessage(input[0].slice());
    }
    return true;
  }
}
registerProcessor("harness-pcm-capture", PcmCaptureProcessor);
`;

export interface AudioCaptureHandle {
  amplitude(): number;
  stop(): Promise<Uint8Array | undefined>;
}

function downsampleToInt16(
  input: Float32Array,
  inputRate: number,
  targetRate: number,
): Int16Array {
  if (inputRate === targetRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]!));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }
  const ratio = inputRate / targetRate;
  const outLength = Math.floor(input.length / ratio);
  const out = new Int16Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j++) {
      sum += input[j]!;
      count++;
    }
    const sample = count > 0 ? sum / count : input[start] ?? 0;
    const clamped = Math.max(-1, Math.min(1, sample));
    out[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
  }
  return out;
}

export async function startPcm16Capture(
  onChunk: (pcm16Le: Uint8Array) => void,
): Promise<AudioCaptureHandle> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("Microphone capture is not supported in this browser.");
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });

  const audioCtx = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE });
  let source: MediaStreamAudioSourceNode | undefined;
  let workletNode: AudioWorkletNode | undefined;
  let scriptNode: ScriptProcessorNode | undefined;
  let workletUrl: string | undefined;
  let stopped = false;

  const pending: number[] = [];
  let currentAmplitude = 0;
  const pushFloatSamples = (samples: Float32Array) => {
    if (stopped) return;
    let sumSq = 0;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i]!;
      sumSq += s * s;
    }
    const rms = samples.length > 0 ? Math.sqrt(sumSq / samples.length) : 0;
    currentAmplitude = currentAmplitude * 0.6 + rms * 0.4;

    const pcm16 = downsampleToInt16(samples, audioCtx.sampleRate, TARGET_SAMPLE_RATE);
    for (let i = 0; i < pcm16.length; i++) {
      pending.push(pcm16[i]!);
    }
    while (pending.length >= CHUNK_SAMPLES) {
      const slice = new Int16Array(pending.splice(0, CHUNK_SAMPLES));
      onChunk(new Uint8Array(slice.buffer, slice.byteOffset, slice.byteLength));
    }
  };

  try {
    if (audioCtx.state === "suspended") {
      await audioCtx.resume();
    }
    source = audioCtx.createMediaStreamSource(stream);
    if (audioCtx.audioWorklet) {
      workletUrl = URL.createObjectURL(
        new Blob([WORKLET_SOURCE], { type: "application/javascript" }),
      );
      await audioCtx.audioWorklet.addModule(workletUrl);
      workletNode = new AudioWorkletNode(audioCtx, "harness-pcm-capture");
      workletNode.port.onmessage = (event: MessageEvent<Float32Array>) => {
        pushFloatSamples(event.data);
      };
      source.connect(workletNode);
      workletNode.connect(audioCtx.destination);
    } else {
      scriptNode = audioCtx.createScriptProcessor(2048, 1, 1);
      scriptNode.onaudioprocess = (event: AudioProcessingEvent) => {
        const channel = event.inputBuffer.getChannelData(0);
        pushFloatSamples(channel);
      };
      source.connect(scriptNode);
      scriptNode.connect(audioCtx.destination);
    }
  } catch (error) {
    if (workletUrl) URL.revokeObjectURL(workletUrl);
    for (const track of stream.getTracks()) track.stop();
    await audioCtx.close().catch(() => {});
    throw error;
  }

  return {
    amplitude() {
      return stopped ? 0 : currentAmplitude;
    },
    async stop() {
      if (stopped) return undefined;
      stopped = true;
      workletNode?.disconnect();
      scriptNode?.disconnect();
      source?.disconnect();
      if (workletUrl) URL.revokeObjectURL(workletUrl);
      for (const track of stream.getTracks()) track.stop();
      await audioCtx.close().catch(() => {});
      if (pending.length === 0) return undefined;
      const tail = new Int16Array(pending.splice(0, pending.length));
      return new Uint8Array(tail.buffer, tail.byteOffset, tail.byteLength);
    },
  };
}
