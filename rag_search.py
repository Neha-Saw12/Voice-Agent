import sys
import os
import json
from typing import List, Dict, Any

from sentence_transformers import SentenceTransformer
import numpy as np


MODEL_NAME = os.environ.get("RAG_EMBED_MODEL", "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2")
_model = None


def get_model():
    global _model
    if _model is None:
        _model = SentenceTransformer(MODEL_NAME)
    return _model


def load_indices(data_dir: str) -> List[Dict[str, Any]]:
    if not os.path.isdir(data_dir):
        return []
    result: List[Dict[str, Any]] = []
    for name in os.listdir(data_dir):
        if not name.endswith(".rag.json"):
            continue
        full = os.path.join(data_dir, name)
        try:
            with open(full, "r", encoding="utf-8") as f:
                obj = json.load(f)
                result.append(obj)
        except Exception:
            continue
    return result


def embed(text: str) -> np.ndarray:
    model = get_model()
    v = model.encode([text], show_progress_bar=False, convert_to_numpy=True, normalize_embeddings=True)[0]
    return v.astype(float)


def search(question: str, data_dir: str, top_k: int = 5) -> List[Dict[str, Any]]:
    indices = load_indices(data_dir)
    if not indices:
        return []

    q_vec = embed(question)
    candidates: List[Dict[str, Any]] = []

    for idx in indices:
        file_name = idx.get("file") or "unknown"
        chunks = idx.get("chunks") or []
        for ch in chunks:
            emb = np.array(ch.get("embedding") or [], dtype=float)
            if emb.size == 0 or emb.shape != q_vec.shape:
                continue
            score = float(np.dot(q_vec, emb))
            candidates.append({
                "file": file_name,
                "id": ch.get("id"),
                "text": ch.get("text"),
                "score": score,
            })

    if not candidates:
        return []

    candidates.sort(key=lambda x: x["score"], reverse=True)
    return candidates[:top_k]


def main(argv: List[str]) -> None:
    if len(argv) < 3:
        print(json.dumps({"error": "Usage: rag_search.py <question> <data_dir> [top_k]"}))
        return

    question = argv[1]
    data_dir = argv[2]
    top_k = 5
    if len(argv) >= 4:
        try:
            top_k = int(argv[3])
        except Exception:
            top_k = 5

    try:
        results = search(question, data_dir, top_k=top_k)
        print(json.dumps({"ok": True, "results": results}, ensure_ascii=False))
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)}))


if __name__ == "__main__":
    main(sys.argv)
