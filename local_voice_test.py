import json
import math
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
import wave

ROOT = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(ROOT, "localVoice.py")
SAMPLE_RATE = 16000
FRAME_SAMPLES = 1280
FRAME_BYTES = FRAME_SAMPLES * 2
FRAME_MS = 80
ENGINES = ("moonshine", "whisper", "parakeet")
SPEECH_TEXT = "Add a blue rectangle to the canvas and move it to the left."
SAPI_SCRIPT = "; ".join(
    [
        "Add-Type -AssemblyName System.Speech",
        "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
        "try { $s.SelectVoice('Microsoft Zira Desktop') } catch { }",
        "$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)",
        "$s.SetOutputToWaveFile($env:SPOKE_TEST_WAV, $fmt)",
        "$s.Speak($env:SPOKE_TEST_TEXT)",
        "$s.SetOutputToNull()",
        "$s.Dispose()",
    ]
)


def engine_status():
    try:
        result = subprocess.run([sys.executable, SCRIPT, "--status"], capture_output=True, text=True, timeout=30, check=False)
        data = json.loads(result.stdout.strip().splitlines()[-1])
        return {engine: data.get(engine) is True for engine in ENGINES}
    except Exception:
        return {engine: False for engine in ENGINES}


def synthesize_speech(text):
    if os.name != "nt":
        return None
    directory = tempfile.mkdtemp(prefix="spoke-voice-py-")
    wav = os.path.join(directory, "speech.wav")
    env = dict(os.environ, SPOKE_TEST_WAV=wav, SPOKE_TEST_TEXT=text)
    try:
        subprocess.run(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", SAPI_SCRIPT],
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=30,
            check=False,
        )
        if not os.path.isfile(wav):
            return None
        with wave.open(wav, "rb") as handle:
            if handle.getnchannels() != 1 or handle.getsampwidth() != 2 or handle.getframerate() != SAMPLE_RATE:
                return None
            return handle.readframes(handle.getnframes())
    except Exception:
        return None
    finally:
        shutil.rmtree(directory, ignore_errors=True)


def frames_of(pcm):
    frames = []
    for offset in range(0, len(pcm), FRAME_BYTES):
        chunk = pcm[offset : offset + FRAME_BYTES]
        if len(chunk) < FRAME_BYTES:
            chunk = chunk + b"\x00" * (FRAME_BYTES - len(chunk))
        frames.append(chunk)
    return frames


def silence(count):
    return [b"\x00" * FRAME_BYTES for _ in range(count)]


def tone(seconds, frequency=440.0, amplitude=0.08):
    total = int(SAMPLE_RATE * seconds)
    samples = [int(amplitude * 32767 * math.sin(2 * math.pi * frequency * index / SAMPLE_RATE)) for index in range(total)]
    return frames_of(struct.pack("<%dh" % total, *samples))


class Worker:
    def __init__(self, engine):
        self.proc = subprocess.Popen(
            [sys.executable, SCRIPT, "--engine", engine],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        self.messages = []
        self.errors = []
        self.lock = threading.Lock()
        self.reader = threading.Thread(target=self._read_stdout, daemon=True)
        self.reader.start()
        self.err_reader = threading.Thread(target=self._read_stderr, daemon=True)
        self.err_reader.start()

    def _read_stdout(self):
        for raw in iter(self.proc.stdout.readline, b""):
            raw = raw.strip()
            if not raw:
                continue
            try:
                message = json.loads(raw.decode("utf-8"))
            except Exception:
                continue
            if isinstance(message, dict):
                with self.lock:
                    self.messages.append(message)

    def _read_stderr(self):
        for raw in iter(self.proc.stderr.readline, b""):
            with self.lock:
                self.errors.append(raw.decode("utf-8", "replace").rstrip())
                if len(self.errors) > 40:
                    del self.errors[0]

    def snapshot(self):
        with self.lock:
            return list(self.messages)

    def stderr_tail(self):
        with self.lock:
            return " | ".join(self.errors[-5:])

    def send_frame(self, frame):
        self.proc.stdin.write(b"A" + frame)
        self.proc.stdin.flush()

    def send_close(self):
        self.proc.stdin.write(b'C{"type":"CloseStream"}\n')
        self.proc.stdin.flush()

    def wait_for(self, predicate, timeout):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if predicate(self.snapshot()):
                return True
            if self.proc.poll() is not None:
                time.sleep(0.15)
                return predicate(self.snapshot())
            time.sleep(0.02)
        return predicate(self.snapshot())

    def finish(self, timeout):
        try:
            self.proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            self.proc.wait()
            return None
        self.reader.join(timeout=2)
        self.err_reader.join(timeout=2)
        return self.proc.returncode

    def kill(self):
        if self.proc.poll() is None:
            self.proc.kill()
        try:
            self.proc.wait(timeout=5)
        except Exception:
            pass


def turn_events(messages):
    return [m for m in messages if m.get("type") == "TurnInfo"]


def check_speech(engine, frames):
    problems = []
    worker = Worker(engine)
    try:
        for frame in frames:
            worker.send_frame(frame)
            time.sleep(FRAME_MS / 1000.0)
        for frame in silence(12):
            worker.send_frame(frame)
            time.sleep(FRAME_MS / 1000.0)
        got_final = worker.wait_for(lambda ms: any(m.get("event") == "EndOfTurn" and m.get("turn_index") == 0 for m in turn_events(ms)), 30)
        worker.send_close()
        code = worker.finish(25)
        messages = worker.snapshot()
        tail = worker.stderr_tail()
    finally:
        worker.kill()
    if not any(m.get("type") == "Ready" for m in messages):
        problems.append("no Ready message")
    if not got_final:
        problems.append("no EndOfTurn for turn 0")
    if code != 0:
        problems.append(f"exit code {code!r} ({tail})")
    if not any(m.get("type") == "Done" for m in messages):
        problems.append("no Done message")
    events = turn_events(messages)
    for event in events:
        if set(event.keys()) != {"type", "event", "turn_index", "transcript"}:
            problems.append(f"unexpected TurnInfo shape: {event}")
        if event.get("event") not in ("Update", "EndOfTurn") or not isinstance(event.get("turn_index"), int) or not isinstance(event.get("transcript"), str):
            problems.append(f"invalid TurnInfo: {event}")
    finals = [m for m in events if m.get("event") == "EndOfTurn"]
    if not finals:
        return problems
    first = finals[0]
    text = str(first.get("transcript", "")).lower()
    for word in ("blue", "rectang", "canvas"):
        if word not in text:
            problems.append(f"final transcript missing {word!r}: {text!r}")
    turns = [m.get("turn_index") for m in finals]
    if len(set(turns)) != len(turns) or turns != sorted(turns):
        problems.append(f"final turn indexes are not unique and increasing: {turns}")
    first_final_index = next(i for i, m in enumerate(events) if m.get("event") == "EndOfTurn")
    interims = [m for m in events[:first_final_index] if m.get("event") == "Update" and m.get("turn_index") == 0 and str(m.get("transcript", "")).strip()]
    if not interims:
        problems.append("no interim Update before EndOfTurn")
    return problems


def check_silence(engine):
    problems = []
    worker = Worker(engine)
    try:
        for frame in silence(25):
            worker.send_frame(frame)
            time.sleep(0.01)
        time.sleep(0.4)
        worker.send_close()
        code = worker.finish(25)
        messages = worker.snapshot()
    finally:
        worker.kill()
    if code != 0:
        problems.append(f"exit code {code!r}")
    spoken = [m for m in turn_events(messages) if str(m.get("transcript", "")).strip()]
    if spoken:
        problems.append(f"silence produced transcript: {spoken}")
    return problems


def check_tone(engine):
    problems = []
    worker = Worker(engine)
    try:
        for frame in tone(1.4):
            worker.send_frame(frame)
            time.sleep(0.04)
        for frame in silence(10):
            worker.send_frame(frame)
            time.sleep(0.04)
        worker.send_close()
        code = worker.finish(30)
        messages = worker.snapshot()
    finally:
        worker.kill()
    if code != 0:
        problems.append(f"exit code {code!r}")
    for event in turn_events(messages):
        if set(event.keys()) != {"type", "event", "turn_index", "transcript"}:
            problems.append(f"unexpected TurnInfo shape: {event}")
    if not any(m.get("type") == "Done" for m in messages):
        problems.append("no Done message")
    return problems


def check_cancel(engine):
    problems = []
    worker = Worker(engine)
    try:
        for frame in silence(6):
            worker.send_frame(frame)
        worker.proc.stdin.close()
        try:
            code = worker.proc.wait(timeout=6)
        except subprocess.TimeoutExpired:
            code = None
        if code != 0:
            problems.append(f"worker did not stop promptly after stdin closed (exit {code!r})")
    finally:
        worker.kill()
    return problems


class RecordingProto:
    def __init__(self):
        self.messages = []

    def send(self, obj):
        self.messages.append(obj)


def load_local_voice_module():
    import importlib.util

    spec = importlib.util.spec_from_file_location("spoke_local_voice", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def check_window_cap():
    problems = []
    try:
        import numpy as np
    except Exception as exc:
        return [f"numpy unavailable: {exc!r}"]
    lv = load_local_voice_module()
    frame_ms = lv.FRAME_MS
    samples = lv.FRAME_SAMPLES
    tone_frame = (0.08 * np.sin(2 * np.pi * 440.0 * np.arange(samples) / lv.SAMPLE_RATE)).astype(np.float32)
    silent_frame = np.zeros(samples, dtype=np.float32)

    def make(proto, decoded):
        def decode(audio):
            decoded.append(len(audio))
            return "word " * 3

        return lv.WindowedEngine(
            proto,
            decode,
            endpoint_ms=600,
            max_window_ms=16000,
            min_utter_ms=800,
            min_new_ms=480,
            min_interval_ms=250,
        )

    voiced = int(22000 / frame_ms)

    # A 22 s monologue must stay one turn and finalise at the endpoint, not at max_window_ms.
    proto = RecordingProto()
    decoded = []
    engine = make(proto, decoded)
    for _ in range(voiced):
        engine.push(tone_frame)
    mid_finals = [m for m in proto.messages if m.get("event") == "EndOfTurn"]
    if mid_finals:
        problems.append(f"22s monologue was finalised mid-speech: {mid_finals}")
    for _ in range(10):
        engine.push(silent_frame)
    finals = [m for m in proto.messages if m.get("event") == "EndOfTurn"]
    if len(finals) != 1:
        problems.append(f"expected one final after the endpoint, got {len(finals)}")
    elif not decoded or decoded[-1] < voiced * samples:
        problems.append(f"final decode only covered {decoded[-1] if decoded else 0} of {voiced * samples} samples")

    # Hard safety cap: 2x the window still forces a final.
    proto = RecordingProto()
    decoded = []
    engine = make(proto, decoded)
    first_final_at = None
    for index in range(int(32000 / frame_ms) + 20):
        engine.push(tone_frame)
        if first_final_at is None and any(m.get("event") == "EndOfTurn" for m in proto.messages):
            first_final_at = (index + 1) * frame_ms
    if first_final_at != 32000:
        problems.append(f"hard cap finalised at {first_final_at} ms instead of 32000 ms")

    # Stream end still finalises an unfinished turn.
    proto = RecordingProto()
    decoded = []
    engine = make(proto, decoded)
    for _ in range(voiced):
        engine.push(tone_frame)
    engine.finish()
    finals = [m for m in proto.messages if m.get("event") == "EndOfTurn"]
    if len(finals) != 1:
        problems.append(f"stream end should finalise the kept turn, got {len(finals)} finals")
    return problems


def main(argv):
    status = engine_status()
    requested = [name for name in argv if name in ENGINES]
    unknown = [name for name in argv if name not in ENGINES]
    if unknown:
        print(f"unknown engine(s): {', '.join(unknown)}")
        return 2
    failures = 0
    started = time.monotonic()
    problems = check_window_cap()
    elapsed = time.monotonic() - started
    if problems:
        failures += 1
        print(f"FAIL window-cap ({elapsed:.1f}s): {'; '.join(problems)}")
    else:
        print(f"PASS window-cap ({elapsed:.1f}s)")
    engines = requested or [name for name in ENGINES if status.get(name)]
    if not engines:
        print("no local engine is provisioned; run setup-voice.ps1 <moonshine|whisper|parakeet>")
        return 1 if failures else 0
    pcm = synthesize_speech(SPEECH_TEXT)
    speech_frames = frames_of(pcm) if pcm else None
    if speech_frames is None:
        print("offline SAPI speech synthesis is unavailable; speech checks will be skipped")
    for engine in engines:
        if not status.get(engine):
            print(f"FAIL {engine}: not provisioned")
            failures += 1
            continue
        checks = [("cancel", lambda: check_cancel(engine)), ("silence", lambda: check_silence(engine)), ("tone", lambda: check_tone(engine))]
        if speech_frames is not None:
            checks.insert(0, ("speech", lambda: check_speech(engine, speech_frames)))
        for label, run in checks:
            started = time.monotonic()
            problems = run()
            elapsed = time.monotonic() - started
            if problems:
                failures += 1
                print(f"FAIL {engine} {label} ({elapsed:.1f}s): {'; '.join(problems)}")
            else:
                print(f"PASS {engine} {label} ({elapsed:.1f}s)")
    print(f"{len(engines)} engine(s) checked, {failures} failure(s)")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
