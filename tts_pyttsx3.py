import sys
import pyttsx3

# Usage: python tts_pyttsx3.py <output_wav_path> <text>


def main():
    if len(sys.argv) < 3:
        raise SystemExit("Usage: python tts_pyttsx3.py <output_wav_path> <text>")

    out_path = sys.argv[1]
    text = sys.argv[2]

    engine = pyttsx3.init()
    # Voice selection can be tuned later; for now use default
    engine.save_to_file(text, out_path)
    engine.runAndWait()


if __name__ == "__main__":
    main()
