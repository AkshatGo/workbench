from flask import Flask, Blueprint
import openai

app = Flask(__name__)
bp = Blueprint("items", __name__, url_prefix="/items")


@bp.route("/", methods=["GET", "POST"])
def items():
    return []


@app.route("/")
def index():
    return "hi"


app.register_blueprint(bp, url_prefix="/api")
