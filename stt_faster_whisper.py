import sys
import json
from faster_whisper import WhisperModel

# Usage: python stt_faster_whisper.py <audio_path> <language>

def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "audio_path required"}))
        return
    audio_path = sys.argv[1]
    language = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2] != "" else None

    # v3 turbo model – valid faster-whisper size name
    # Note: this is a large model; you can change to "small" or "base" if needed.
    model_name = "large-v3-turbo"
    model = WhisperModel(model_name, device="auto", compute_type="auto")

    segments, info = model.transcribe(audio_path, language=language)
    text = "".join(segment.text for segment in segments).strip()
    print(json.dumps({"text": text}))


if __name__ == "__main__":
    main()
