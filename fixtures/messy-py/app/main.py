import os

import requests
import yaml

from app.utils import total

API_URL = os.getenv("API_URL", "http://localhost:8000")


def run(values):
    print("DEBUG run", values)
    return {"total": total(values), "source": API_URL}


def fetch():
    return requests.get(API_URL, timeout=5).json()


def load(path):
    with open(path) as f:
        return yaml.safe_load(f)


def parse_date(value):
    pass  # TODO: implement
