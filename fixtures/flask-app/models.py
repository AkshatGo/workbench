from flask_sqlalchemy import SQLAlchemy

db = SQLAlchemy()


class Note(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    body = db.Column(db.Text)


class UserProfile(db.Model):
    id = db.Column(db.Integer, primary_key=True)
