# Nearhood — Full-stack hyperlocal discovery

Stack:
- Frontend: Next.js App Router, React, Tailwind CSS, Lucide icons, Leaflet
- Backend: FastAPI (Python), SQLAlchemy + PostgreSQL (`psycopg`), Redis (live vendor GPS)

## Run locally

### 1) Start PostgreSQL & Redis
- Create a PostgreSQL database named `nearhood_db`.
- Start Redis (e.g. Redis or Memurai Developer Edition on Windows) on port `6379`.

### 2) Start FastAPI
```bash
cd backend
python -m venv .venv
# Windows:
.venv\Scripts\activate
# macOS/Linux:
source .venv/bin/activate
pip install -r requirements.txt
# Copy backend/.env.example to backend/.env and fill in DATABASE_URL, JWT_SECRET, REDIS_URL, and SMTP settings
uvicorn main:app --reload --host 127.0.0.1 --port 8000
```
API docs: http://127.0.0.1:8000/docs

### 3) Start Next.js in another terminal
```bash
cd frontend
npm install
# Copy frontend/.env.example to frontend/.env.local
npm run dev
```
Open http://localhost:3000

The frontend uses `NEXT_PUBLIC_API_URL` and defaults to `http://127.0.0.1:8000`.

## Deploy on Render (Blueprint)

This repository includes `render.yaml` to provision and connect:
- `nearhood-db` (PostgreSQL)
- `nearhood-redis` (Render Key Value / Redis)
- `nearhood-backend` (FastAPI Python web service)
- `nearhood-frontend` (Next.js web service)

1. In the Render Dashboard, click **New +** → **Blueprint** and select this repository.
2. When prompted (or after the initial deploy), set:
   - On `nearhood-backend`: `CORS_ORIGINS` = `https://<your-frontend-service>.onrender.com` (plus `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_FROM_EMAIL` for email OTP).
   - On `nearhood-frontend`: `NEXT_PUBLIC_API_URL` = `https://<your-backend-service>.onrender.com`, then trigger **Manual Deploy → Clear build cache & deploy** on `nearhood-frontend` so Next.js bakes the URL into the client bundle.
