import argparse
import os

import soundfile as sf
import torch
from transformers import AutoModelForTextToSpeech, AutoProcessor

_MODEL_CACHE = {}


def load_components(lang_code: str):
    model_id = os.environ.get("MMS_TTS_MODEL_ID") or f"facebook/mms-tts-{lang_code}"
    if lang_code not in _MODEL_CACHE:
        processor = AutoProcessor.from_pretrained(model_id)
        model = AutoModelForTextToSpeech.from_pretrained(model_id)
        _MODEL_CACHE[lang_code] = (processor, model)
    return _MODEL_CACHE[lang_code]


def _resolve_sample_rate(model) -> int:
    for attr in ("sampling_rate", "sample_rate"):
        value = getattr(model.config, attr, None)
        if isinstance(value, (int, float)) and value > 0:
            return int(value)
    audio_cfg = getattr(model.config, "audio_encoder_config", None)
    if audio_cfg and isinstance(audio_cfg, dict) and "sampling_rate" in audio_cfg:
        return int(audio_cfg["sampling_rate"])
    # MMS models default to 16kHz
    return 16000


def synthesize(text: str, lang_code: str, output_path: str):
    processor, model = load_components(lang_code)
    inputs = processor(text=text, return_tensors="pt")
    with torch.no_grad():
        generated = model.generate(**inputs)

    waveform = generated.cpu().numpy().squeeze()
    sample_rate = _resolve_sample_rate(model)
    sf.write(output_path, waveform, sample_rate)


def main():
    parser = argparse.ArgumentParser(description="Generate speech using Facebook MMS-TTS")
    parser.add_argument("--text", required=True, help="Text to synthesize")
    parser.add_argument("--language", required=True, help="ISO-639-3 language code (e.g., hin, eng)")
    parser.add_argument("--output", required=True, help="Output WAV path")
    args = parser.parse_args()

    out_dir = os.path.dirname(args.output)
    if out_dir:
        os.makedirs(out_dir, exist_ok=True)
    synthesize(args.text, args.language, args.output)


if __name__ == "__main__":
    main()
