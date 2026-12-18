import { useCallback, useEffect, useRef, useState } from 'react';
import { AudioLines, Square } from 'lucide-react';
import { openMicrophone, supportsSpeechTrack } from './microphone.ts';

export function MicrophonePicker({ value, browserVoice, change }: {
  value: string;
  browserVoice: boolean;
  change: (id: string) => void;
}) {
  const [inputs, setInputs] = useState<MediaDeviceInfo[] | null>(null);
  const [error, setError] = useState('');
  const [testing, setTesting] = useState(false);
  const level = useRef<HTMLMeterElement>(null);
  const test = useRef<AbortController | null>(null);
  const devices = navigator.mediaDevices;
  const version = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++version.current;
    try {
      const list = await devices.enumerateDevices();
      if (request === version.current) setInputs(list.filter(d => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default'));
    } catch {
      if (request === version.current) setError('Microphone list unavailable. Check site permissions.');
    }
  }, [devices]);

  useEffect(() => {
    void refresh();
    devices?.addEventListener?.('devicechange', refresh);
    return () => {
      version.current++;
      devices?.removeEventListener?.('devicechange', refresh);
      test.current?.abort();
    };
  }, [devices, refresh]);

  const toggleTest = async () => {
    if (test.current) {
      test.current.abort();
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    test.current = controller;
    setTesting(true);
    setError('');
    let ctx: AudioContext | undefined;
    let stream: MediaStream | undefined;
    let frame = 0;
    const timer = window.setTimeout(() => controller.abort(), 10000);
    signal.onabort = () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach(track => track.stop());
      void ctx?.close();
      test.current = null;
      setTesting(false);
    };
    try {
      stream = await openMicrophone(value);
      if (signal.aborted) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      void refresh();
      stream.getAudioTracks()[0].onended = () => controller.abort();
      ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      ctx.createMediaStreamSource(stream).connect(analyser);
      await ctx.resume();
      const data = new Float32Array(analyser.fftSize);
      const draw = () => {
        if (signal.aborted) return;
        analyser.getFloatTimeDomainData(data);
        const rms = Math.sqrt(data.reduce((sum, v) => sum + v * v, 0) / data.length);
        if (level.current) level.current.value = Math.min(1, Math.sqrt(rms * 4));
        frame = requestAnimationFrame(draw);
      };
      draw();
    } catch (reason) {
      if (signal.aborted) return;
      setError(reason instanceof DOMException && reason.name === 'NotAllowedError'
        ? 'Allow microphone access in your browser and Windows privacy settings.'
        : 'Could not open this microphone. Check the connection or choose another input.');
      controller.abort();
    }
  };

  const missing = value && inputs && !inputs.some(input => input.deviceId === value);
  const hidden = inputs && !inputs.some(input => input.label);
  return <div className="preference microphone-picker">
    <strong>Microphone</strong>
    <div className="microphone-controls">
      <select aria-label="Microphone" value={value} onChange={event => {
        test.current?.abort();
        setError('');
        change(event.target.value);
      }}>
        <option value="">System default</option>
        {value && (!inputs || missing) && <option value={value} disabled>Saved microphone</option>}
        {inputs?.map((input, index) => <option key={input.deviceId} value={input.deviceId}>
          {input.label || `Microphone ${index + 1}`}
        </option>)}
      </select>
      <button className="btn" type="button" onClick={toggleTest} disabled={!devices?.getUserMedia}>
        {testing ? <Square size={13} /> : <AudioLines size={15} />}
        {testing ? 'Stop test' : 'Test mic'}
      </button>
    </div>
    {testing && <meter aria-label="Microphone input level" min={0} max={1} ref={level} />}
    <span role="status">{error || (testing ? 'Speak to check the level. This local test stops after 10 seconds.'
      : browserVoice && value && !supportsSpeechTrack() ? 'Choose a different voice provider or System default. This browser cannot route its speech service to a specific mic.'
      : hidden ? 'Use Test mic to allow access and reveal available microphones.'
      : missing ? 'Saved microphone unavailable. Reconnect it or select another input.'
      : 'Applies next time you start listening. The test stays on this device.')}</span>
  </div>;
}
