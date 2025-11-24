import argparse
import base64
import os
import uuid

import requests

DEFAULT_API_URL = os.environ.get('FASTAPI_TTS_URL', 'http://192.168.0.27:8000/tts')
DEFAULT_OUTPUT_DIR = os.environ.get('FASTAPI_TTS_DIR')


def generate_tts(text, language="Gujarati", audio_format="wav", output_dir=None, api_url=None):
    """Send text to the FastAPI TTS service and return the saved WAV file path."""
    if not text or not text.strip():
        raise ValueError('text is required')

    payload = {
        'text': text,
        'language': language or 'Gujarati',
        'format': audio_format or 'wav'
    }
    url = api_url or DEFAULT_API_URL

    try:
        response = requests.post(url, json=payload, timeout=120)
        response.raise_for_status()
    except requests.RequestException as exc:
        raise RuntimeError(f'TTS request failed: {exc}') from exc

    try:
        data = response.json()
    except ValueError as exc:
        raise RuntimeError('TTS response was not valid JSON') from exc

    audio_b64 = data.get('audio')
    if not audio_b64:
        raise RuntimeError('TTS response did not include audio data')

    try:
        audio_bytes = base64.b64decode(audio_b64)
    except (base64.binascii.Error, ValueError) as exc:
        raise RuntimeError('TTS audio data was not valid Base64') from exc

    target_dir = output_dir or DEFAULT_OUTPUT_DIR or os.path.join(os.path.dirname(__file__), 'tmp_tts')
    os.makedirs(target_dir, exist_ok=True)

    filename = f"tts-{uuid.uuid4().hex}.{audio_format or 'wav'}"
    file_path = os.path.join(target_dir, filename)

    with open(file_path, 'wb') as handle:
        handle.write(audio_bytes)

    return file_path


def main():
    parser = argparse.ArgumentParser(description='Generate speech using FastAPI TTS endpoint')
    parser.add_argument('--text', required=True, help='Text to synthesize')
    parser.add_argument('--language', default='Gujarati', help='Language name expected by the API')
    parser.add_argument('--format', default='wav', help='Audio format (default: wav)')
    parser.add_argument('--dir', dest='output_dir', help='Directory to store the generated audio')
    args = parser.parse_args()

    output_path = generate_tts(
        text=args.text,
        language=args.language,
        audio_format=args.format,
        output_dir=args.output_dir
    )
    print(output_path)


if __name__ == '__main__':
    main()
    # Example:
    # >>> generate_tts("હેલો તમે કેમ છો?", "Gujarati")
