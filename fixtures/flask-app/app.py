from flask import Flask, Blueprint, render_template
import openai

from models import db, Note

app = Flask(__name__)
bp = Blueprint("items", __name__, url_prefix="/items")


@bp.route("/", methods=["GET", "POST"])
def items():
    return []


@app.route("/")
def index():
    return render_template("index.html", notes=Note.query.all())


def health():
    return "ok"


app.add_url_rule("/health", view_func=health)
app.register_blueprint(bp, url_prefix="/api")
