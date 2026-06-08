# Stage 1: Build frontend
# Build context is the repository root (see docker-compose `build: .`).
# We preserve the repo's relative layout (frontend/ and brand/ as siblings under /app)
# so that Vite's publicDir (../brand) and imports resolve identically to local dev.
FROM node:20-alpine AS frontend-builder
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
COPY brand /app/brand
RUN npm run build

# Stage 2: Build Go backend
FROM golang:1.26-alpine AS backend-builder
WORKDIR /app/backend
COPY backend/go.mod ./go.mod
RUN go mod download
COPY backend/ ./
RUN CGO_ENABLED=0 go build -ldflags="-s -w" -o substrate-observe .

# Stage 3: Serve frontend + backend
FROM alpine:3.19
WORKDIR /app
RUN apk add --no-cache ca-certificates && \
    addgroup -S nonroot && adduser -S nonroot -G nonroot
COPY --from=backend-builder /app/backend/substrate-observe ./substrate-observe
COPY --from=frontend-builder /app/frontend/dist ./dist
EXPOSE 8080
USER nonroot:nonroot
CMD ["./substrate-observe"]
