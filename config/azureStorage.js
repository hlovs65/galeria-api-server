import { BlobServiceClient } from '@azure/storage-blob';
import dotenv from 'dotenv';

// Cargamos las variables de entorno
dotenv.config({ path: '.env.local' });

const connectionString = process.env.AZURE_STORAGE_CONNECTION_STRING;
const containerName = process.env.AZURE_STORAGE_CONTAINER_NAME;

if (!connectionString || !containerName) {
  throw new Error("Faltan las variables de entorno de Azure Storage.");
}

// 1. Creamos el cliente del servicio (El que habla con Azure)
const blobServiceClient = BlobServiceClient.fromConnectionString(connectionString);

// 2. Creamos el cliente del contenedor (El que maneja tu "carpeta" de fotos)
export const containerClient = blobServiceClient.getContainerClient(containerName);

// --- PRUEBA DE CONEXIÓN ---
console.log("✅ Configuración de Azure cargada.");
console.log(`📂 Apuntando al contenedor: ${containerClient.containerName}`);