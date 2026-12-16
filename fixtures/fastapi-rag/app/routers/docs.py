from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session
from app.db import get_db
from app.models import Document

router = APIRouter(prefix="/docs")


@router.get("/{doc_id}")
def get_doc(doc_id: int, db: Session = Depends(get_db)):
    return db.get(Document, doc_id)


@router.api_route("/{doc_id}/reindex", methods=["POST", "PUT"])
def reindex(doc_id: int):
    return {"queued": doc_id}
