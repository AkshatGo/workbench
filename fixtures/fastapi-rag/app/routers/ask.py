from fastapi import APIRouter
from ..services.llm import complete

router = APIRouter(prefix="/ask", tags=["ask"])


@router.post("")
async def ask(q: str):
    return {"answer": await complete(q)}
