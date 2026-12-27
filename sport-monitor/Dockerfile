FROM python:3.13-slim
WORKDIR /srv
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && useradd --system app
COPY app app
ENV DATA_DIR=/data PYTHONUNBUFFERED=1
EXPOSE 8000
# Das Volume gehört beim ersten Start root, die App selbst läuft ohne Root-Rechte.
CMD ["sh", "-c", "mkdir -p /data && chown -R app /data && exec setpriv --reuid=app --regid=app --clear-groups uvicorn app.main:create_app --factory --host 0.0.0.0 --port 8000"]
