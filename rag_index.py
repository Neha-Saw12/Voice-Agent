import sys
import os
import json
import re
from typing import List, Dict

import PyPDF2
from sentence_transformers import SentenceTransformer
import numpy as np


MODEL_NAME = os.environ.get("RAG_EMBED_MODEL", "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2")
_model = None


def get_model():
    global _model
    if _model is None:
        _model = SentenceTransformer(MODEL_NAME)
    return _model


def extract_text_from_pdf(pdf_path: str) -> str:
    reader = PyPDF2.PdfReader(pdf_path)
    parts: List[str] = []
    for page in reader.pages:
        text = page.extract_text() or ""
        if text:
            parts.append(text)
    return "\n".join(parts)


def extract_text(path: str) -> str:
    """Extract text from a PDF or a plain/text-like file (e.g. HTML)."""
    ext = os.path.splitext(path)[1].lower()
    if ext == ".pdf":
        return extract_text_from_pdf(path)

    # Fallback: treat as text / HTML
    try:
        with open(path, "r", encoding="utf-8", errors="ignore") as f:
            text = f.read()
    except Exception:
        return ""

    # Very basic HTML tag stripping so we don't embed raw tags
    text = re.sub(r"<[^>]+>", " ", text)
    return text


def chunk_text(text: str, chunk_size: int = 800, overlap: int = 200) -> List[str]:
    text = text.replace("\r", " ")
    text = " ".join(text.split())
    chunks: List[str] = []
    start = 0
    while start < len(text):
        end = min(len(text), start + chunk_size)
        chunk = text[start:end].strip()
        if chunk:
            chunks.append(chunk)
        if end == len(text):
            break
        start = end - overlap
        if start < 0:
            start = 0
    return chunks


def embed_texts(texts: List[str]) -> List[List[float]]:
    if not texts:
        return []
    model = get_model()
    vecs = model.encode(texts, show_progress_bar=False, convert_to_numpy=True, normalize_embeddings=True)
    return vecs.astype(float).tolist()


def build_index(source_path: str, data_dir: str) -> str:
    if not os.path.isfile(source_path):
        raise FileNotFoundError(source_path)

    base = os.path.basename(source_path)
    name, _ = os.path.splitext(base)
    index_path = os.path.join(data_dir, f"{name}.rag.json")

    full_text = extract_text(source_path)
    if not full_text.strip():
        raise ValueError("No text extracted from source file")

    chunks = chunk_text(full_text)
    embeddings = embed_texts(chunks)

    data: Dict = {
        "file": base,
        "pdf_path": os.path.abspath(source_path),
        "chunks": [
            {
                "id": i,
                "text": chunks[i],
                "embedding": embeddings[i],
            }
            for i in range(len(chunks))
        ],
    }

    os.makedirs(data_dir, exist_ok=True)
    with open(index_path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)

    return index_path


def main(argv: List[str]) -> None:
    if len(argv) < 3:
        print(json.dumps({"error": "Usage: rag_index.py <pdf_path> <data_dir>"}))
        return

    pdf_path = argv[1]
    data_dir = argv[2]

    try:
        index_path = build_index(pdf_path, data_dir)
        print(json.dumps({"ok": True, "index_path": index_path}))
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)}))


if __name__ == "__main__":
    main(sys.argv)
