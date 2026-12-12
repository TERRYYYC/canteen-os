#!/usr/bin/env python3
"""Offline MLX Whisper adapter; called only with a complete local WAV/model."""
import json
import os
import sys
import wave
from pathlib import Path


def bound_final_segment(result, duration_ms):
    """Separate predictions in Whisper's padded tail from real audio evidence."""
    usable = []
    outside = []
    for segment in result.get("segments", []):
        start, end = segment["start"] * 1000, segment["end"] * 1000
        if start < 0 or end < start:
            raise ValueError("asr: invalid segment order")
        if start >= duration_ms or end > duration_ms + 1000:
            outside.append(segment)
            continue
        if end > duration_ms:
            segment = {**segment, "modelEndSeconds":segment["end"], "end":duration_ms / 1000}
        usable.append(segment)
    result["segments"] = usable
    if outside:
        result["outsideAudioSegments"] = outside
        if "text" in result:
            result["modelText"] = result["text"]
            result["text"] = "".join(s["text"] for s in usable)


def main():
    audio_path, model_path, language, output_path = sys.argv[1:]
    if not Path(model_path).is_dir():
        raise ValueError("ASR requires an existing local model directory")
    os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_DATASETS_OFFLINE="1")
    import mlx_whisper
    with wave.open(audio_path, "rb") as wav:
        if wav.getframerate() != 16000 or wav.getnchannels() != 1:
            raise ValueError("ASR input must be the full 16 kHz mono WAV")
        frames = wav.getnframes()
    result = mlx_whisper.transcribe(audio_path, path_or_hf_repo=model_path, language=language,
                                    condition_on_previous_text=False, temperature=0.0, verbose=None)
    bound_final_segment(result, round(frames / 16))
    payload = {"engine": "mlx-whisper", "modelPath": model_path,
               "settings": {"conditionOnPreviousText": False, "language": language, "temperature": 0.0},
               "audio": {"sampleRate": 16000, "frames": frames, "durationMs": round(frames / 16)},
               "result": result}
    Path(output_path).write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
