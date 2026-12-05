# Immagine base: Node.js 22 su Alpine (leggera)
FROM node:22-alpine

# Cartella di lavoro dell'applicazione nel container
WORKDIR /app

# Copia prima solo i manifest e installa le dipendenze di produzione:
# questo layer resta in cache finché package.json / package-lock.json non cambiano
COPY package*.json ./
RUN npm install --omit=dev

# Copia il codice del server e la pagina di documentazione statica.
# Sono copiati nell'immagine: dopo ogni modifica serve un nuovo build (docker compose up --build)
COPY src ./src
COPY public ./public

# Porta HTTP su cui ascolta il server
ENV PORT=3000
EXPOSE 3000

# Avvio del servizio (crea/aggiorna lo schema del db all'avvio, vedi src/init.sql)
CMD ["node", "src/index.js"]
