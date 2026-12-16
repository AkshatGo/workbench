from fastapi import FastAPI
from .routers import ask, docs

app = FastAPI(title="RAG")
app.include_router(ask.router)
app.include_router(docs.router, prefix="/v1")


@app.get("/health")
def health():
    return {"ok": True}
