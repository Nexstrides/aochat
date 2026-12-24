#!/usr/bin/env python3
"""Emails the website's contact form. Standard library only.

nginx passes POST /contact/send to this program. Each message is written to disk
first and deleted once the mail server has accepted it, so nothing is lost while
mail is down. Installed and started by setup-server.sh, or by setup-contact.sh
alone on a server that does not run the full setup yet.

    contact.py          run the service
    contact.py --test   send one test email and say how it went
"""
import json
import os
import re
import smtplib
import ssl
import sys
import threading
import time
import uuid
from email.message import EmailMessage
from email.utils import formatdate, make_msgid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs

SITE = os.environ.get("CONTACT_SITE", "https://aochat.nexstrides.org")
TO = os.environ.get("CONTACT_TO", "it@nexstrides.com")
PORT = int(os.environ.get("CONTACT_PORT", "4710"))
SMTP_HOST = os.environ.get("SMTP_HOST", "mail.privateemail.com")
SMTP_PORT = int(os.environ.get("SMTP_PORT", "465"))
# The mailbox that sends the messages. It can differ from the one they go to.
SMTP_USER = os.environ.get("SMTP_USER", "it@nexstrides.org")
PASSWORD_FILE = Path(os.environ.get("CONTACT_PASSWORD_FILE") or Path(os.environ.get("CREDENTIALS_DIRECTORY", "/etc/aochat")) / "contact-password")
QUEUE = Path(os.environ.get("STATE_DIRECTORY", "/var/lib/aochat-contact"))

RETRY_SECONDS = int(os.environ.get("CONTACT_RETRY_SECONDS", "600"))
MAX_BODY = 32 * 1024
MAX_WAITING = 500
TOPICS = {"problem": "Problem", "question": "Question", "idea": "Idea"}
# Anchored, and domain labels have no dot, so a long address cannot make the pattern backtrack.
EMAIL = re.compile(r"^[^\s@<>,;:\"()\[\]\\]+@(?:[^\s@<>,;:\"()\[\]\\.]+\.)+[^\s@<>,;:\"()\[\]\\.]{2,}")

new_message = threading.Event()


def log(text):
    print(text, flush=True)


def one_line(text, limit):
    return re.sub(r"\s+", " ", re.sub(r"[\x00-\x1f\x7f]", " ", text)).strip()[:limit]


def read_form(body):
    """The checked form, None for a robot, or ValueError with words for the visitor."""
    fields = parse_qs(body.decode("utf-8", "strict"), keep_blank_values=True, max_num_fields=20)
    get = lambda name: fields.get(name, [""])[0]
    if get("website"):  # A field people cannot see.
        return None
    email = get("email").strip()
    message = re.sub(r"[\x00-\x08\x0b-\x1f\x7f]", "", get("message").replace("\r\n", "\n")).strip()
    if len(email) > 200 or not EMAIL.fullmatch(email) or not email.isascii():
        raise ValueError("Please enter a valid email address, so we can reply.")
    if len(message) < 10:
        raise ValueError("Please describe what happened in a little more detail.")
    if len(message) > 5000:
        raise ValueError("Please shorten your message to 5,000 characters.")
    return {
        "topic": TOPICS.get(get("topic"), "Message"),
        "email": email,
        "app": one_line(get("app"), 60),
        "version": one_line(get("version"), 30),
        "message": message,
        "time": int(time.time()),
    }


def compose(report):
    mail = EmailMessage()
    start = one_line(report["message"], 60)
    mail["Subject"] = f"AOChat {report['topic'].lower()}: " + (f"{report['app']}: " if report["app"] else "") + start
    mail["From"] = f"AOChat website <{SMTP_USER}>"
    mail["To"] = TO
    mail["Reply-To"] = report["email"]
    mail["Date"] = formatdate(report["time"], localtime=True)
    mail["Message-ID"] = make_msgid(domain=SMTP_USER.rpartition("@")[2])
    mail.set_content(
        f"{report['message']}\n\n"
        "--\n"
        f"Type: {report['topic']}\n"
        f"From: {report['email']}\n"
        f"App: {report['app'] or 'not given'}\n"
        f"AOChat version: {report['version'] or 'not given'}\n"
        f"Sent from {SITE}/contact/. Replying answers the sender.\n"
    )
    return mail


def send(mail):
    password = PASSWORD_FILE.read_text("utf-8").rstrip("\r\n") if PASSWORD_FILE.is_file() else ""
    if not password:
        raise RuntimeError("no mailbox password is set; run setup-server.sh or setup-contact.sh again")
    context = ssl.create_default_context()
    if SMTP_PORT == 465:
        server = smtplib.SMTP_SSL(SMTP_HOST, SMTP_PORT, timeout=30, context=context)
    else:
        server = smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=30)
    with server:
        if SMTP_PORT != 465:
            server.starttls(context=context)
        server.login(SMTP_USER, password)
        server.send_message(mail)


def send_waiting():
    """Send everything on disk, oldest first. What fails stays there for the next round."""
    for file in sorted(QUEUE.glob("*.json")):
        try:
            send(compose(json.loads(file.read_text("utf-8"))))
        except (smtplib.SMTPDataError, smtplib.SMTPRecipientsRefused, smtplib.SMTPSenderRefused) as error:
            log(f"The mail server refused one message: {error}")
            continue  # It may be about this message only.
        except Exception as error:
            log(f"Could not send, {len(list(QUEUE.glob('*.json')))} waiting: {type(error).__name__}: {error}")
            return
        file.unlink()
        log("Sent one message")


def sender():
    while True:
        new_message.clear()
        send_waiting()
        new_message.wait(RETRY_SECONDS)


def save(report):
    QUEUE.mkdir(parents=True, exist_ok=True)
    name = f"{time.time_ns()}-{uuid.uuid4().hex[:8]}"
    part = QUEUE / f"{name}.part"
    part.write_text(json.dumps(report), "utf-8")
    part.replace(QUEUE / f"{name}.json")


PAGE = """<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>{title} - AOChat</title><link rel="stylesheet" href="/styles.css"></head>
<body><main class="section"><div class="container container--narrow section__head"><h1>{title}</h1><p class="sub">{text}</p><p class="sub"><a href="/contact/">Back to the contact page</a></p></div></main></body></html>"""


class Handler(BaseHTTPRequestHandler):
    server_version = "aochat-contact"
    sys_version = ""
    timeout = 20

    def answer(self, status, error=None):
        if "application/json" in self.headers.get("Accept", ""):
            kind, body = "application/json", json.dumps({"ok": error is None, "error": error})
        elif error:
            kind, body = "text/html; charset=utf-8", PAGE.format(title="Your message was not sent", text=error)
        else:
            kind, body = "text/html; charset=utf-8", PAGE.format(title="Thank you", text="We got your message and will reply by email.")
        data = body.encode()
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(data)
        self.close_connection = True

    def do_POST(self):
        length = self.headers.get("Content-Length", "")
        if self.path != "/contact/send":
            return self.answer(404, "There is nothing here.")
        if self.headers.get("Origin", SITE) != SITE:
            return self.answer(403, "Please use the form on our website.")
        if not length.isdigit() or int(length) > MAX_BODY:
            return self.answer(413, "Your message is too long.")
        try:
            report = read_form(self.rfile.read(int(length)))
        except UnicodeDecodeError:
            return self.answer(400, "We could not read your message.")
        except ValueError as error:
            return self.answer(400, str(error))
        if report:
            try:
                if len(list(QUEUE.glob("*.json"))) >= MAX_WAITING:
                    raise OSError("too many messages are waiting")
                save(report)
            except OSError as error:
                log(f"Could not save a message: {error}")
                return self.answer(503, f"Something went wrong here. Please email {TO} instead.")
            new_message.set()
        self.answer(200)

    def log_message(self, *args):
        pass  # nginx keeps the access log.


def main():
    if "--test" in sys.argv:
        report = {"topic": "Test", "email": TO, "app": "", "version": "", "message": "The contact form on your website can send email.", "time": int(time.time())}
        try:
            send(compose(report))
        except Exception as error:
            sys.exit(f"Could not send a test email: {type(error).__name__}: {error}")
        log(f"Sent a test email to {TO}")
        return
    QUEUE.mkdir(parents=True, exist_ok=True)
    threading.Thread(target=sender, daemon=True).start()
    log(f"Listening on 127.0.0.1:{PORT}, {len(list(QUEUE.glob('*.json')))} waiting")
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()
