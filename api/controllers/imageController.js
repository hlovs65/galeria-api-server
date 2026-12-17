// api/controllers/imageController.js

import path from 'path';
import crypto from 'crypto';
import archiver from 'archiver';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { createClient } from '@supabase/supabase-js';
// Configuración de Supabase
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_KEY;

// Verificamos que las piezas estén completas antes de armar el cliente
if (!supabaseUrl || !supabaseKey) {
    console.error("❌ ERROR: Faltan las credenciales de Supabase en el archivo .env");
}

const supabase = createClient(supabaseUrl, supabaseKey);

// Definir __dirname en módulos ESM
const __filename = fileURLToPath(import.meta.url); // Ruta completa del archivo actual
const __dirname = path.dirname(__filename);  // Directorio del archivo actual
console.log('Nombre del archivo actual __filename:', __filename);
console.log('Directorio actual __dirname:', __dirname);

// Ruta al archivo JSON de datos
const imageDatosPath = path.join(__dirname, '..', 'data', 'imageDatos.json');

// Nuevo controlador para descargar imágenes comprimidas
export const downloadImages = (req, res, images) => {
    const { imageIds } = req.body;
    console.log('IDs de imágenes recibidos para descargar:', imageIds);
    // Validar que se enviaron IDs
    if (!imageIds || imageIds.length === 0) {
        return res.status(400).json({ message: 'No se recibieron IDs de imágenes para descargar' });
    }

    const archive = archiver('zip', {
        zlib: { level: 9 } // Nivel de compresión
    });

    // Configura la respuesta para el archivo ZIP
    res.attachment('mi-galeria-de-imagenes.zip');
    archive.pipe(res);

    // Agrega los archivos al ZIP
    imageIds.forEach(id => {
        const image = images.find(img => parseInt(img.id) === id);
        if (image) {
            const filePath = path.join(__dirname, '..', '..', 'assets', image.filename);
            archive.file(filePath, { name: image.filename });
        }
    });

    // Finaliza el archivo ZIP
    archive.finalize();

    // Manejo de errores
    archive.on('error', (err) => {
        console.error('Error al comprimir:', err);
        res.status(500).send('Error interno del servidor.');
    });
};

// Controlador para crear una nueva imagen
export const createImage = async (req, res, backupImages) => {
    try {
        // 1. [INICIO] Extraer datos del formulario
        const { title, description } = req.body;
        const file = req.file; // El archivo que viene de Multer

        if (!file) {
            return res.status(400).json({ error: "No se subió ninguna imagen" });
        }

        // 2. Subir el archivo físico al Storage de Supabase
        // Esto va antes de guardar en la tabla
        // Reemplaza caracteres especiales y espacios
        const cleanName = file.originalname
            .normalize("NFD") // Descompone caracteres (la ñ se vuelve n + ~)
            .replace(/[\u0300-\u036f]/g, "") // Quita los acentos y tildes
            .replace(/[^a-zA-Z0-9.\-]/g, "_"); // Cambia todo lo que no sea letra/número por guion bajo

        const fileName = `${Date.now()}-${cleanName}`;
        const { data: uploadData, error: uploadError } = await supabase
            .storage
            .from('NovaGrid') // Tu bucket
            .upload(fileName, file.buffer, {
                contentType: file.mimetype,
                upsert: false // No sobrescribir archivos existentes
            });

        if (uploadError) throw uploadError;

        // 3. [NUEVO] Obtener la URL pública que generó Supabase
        const { data: urlData } = supabase
            .storage
            .from('NovaGrid') // Tu bucket
            .getPublicUrl(fileName);

        const nuevaUrl = urlData.publicUrl;

        // 4. [CONTINUACIÓN] Crear el objeto para la Base de Datos y el JSON
        const newImage = {
            id: Date.now(),
            title: req.body.title,
            description: req.body.description,
            imageUrl: nuevaUrl, // Usamos la URL que acabamos de obtener
            filename: fileName // Guardamos el nombre del archivo para referencia futura
        };

        // 5. Guardar en la tabla 'productos'
        const { error: dbError } = await supabase
            .from('productos') // El nombre de tu tabla en Supabase 
            .insert([newImage]);

        if (dbError) throw dbError;

        // 6. [FINAL] Actualizar el respaldo local .json
        backupImages.push(newImage);
        const rutaJson = path.join(__dirname, '../data/imageDatos.json');
        fs.writeFileSync(rutaJson, JSON.stringify(backupImages, null, 2));

        res.status(201).json(newImage);

    } catch (error) {
        console.error("Error en el proceso:", error.message);
        res.status(500).json({ error: "Error al procesar la solicitud" });
    }
};

// Controlador para obtener todas las imagenes (sincronizando con el Storage)
// Controlador para obtener la lista real de archivos desde el Storage
export const getImages = async (req, res, backupImages) => {
    try {
        const { data: files, error: errorDeStorage } = await supabase.storage.from('NovaGrid').list();
        const { data: dbData, error: errorDeDB } = await supabase.from('productos').select('*');

        // 1. Filtramos dbData para asegurarnos de que solo procesamos filas con datos reales
        // Esto elimina "filas fantasma" que tengan el nombre vacío
        const dbValida = dbData ? dbData.filter(p => p.filename && p.imageUrl) : [];

        // 2. Si la DB realmente tiene productos válidos
        if (dbValida.length > 0) {
            const imagesFinal = dbValida.filter(producto => 
                files?.some(file => file.name === producto.filename)
            );

            // Si después de filtrar por archivos físicos aún tenemos algo, lo mandamos
            if (imagesFinal.length > 0) {
                console.log("✅ Datos válidos encontrados en Supabase");
                return res.json(imagesFinal);
            }
        }

        // 3. Si no hubo datos válidos o la DB está vacía, usamos el JSON
        console.log("📦 Usando respaldo local (JSON).");
        return res.json(backupImages);

    } catch (error) {
        console.error("❌ Error crítico, usando JSON:", error.message);
        return res.json(backupImages);
    }
};

// ➡️ Controlador para obtener una imagen por ID (Priorizando Supabase)
export const getImageById = async (req, res, backupImages) => {
    try {
        const { id } = req.params;
        const numericId = parseInt(id);

        // 1. INTENTO EN SUPABASE: Buscamos el registro fresco en la tabla
        const { data: image, error } = await supabase
            .from('productos')
            .select('*')
            .eq('id', numericId)
            .single(); // Traemos solo un objeto, no un arreglo

        if (error) {
            console.warn(`⚠️ Supabase no encontró el ID ${id}. Buscando en respaldo local...`);
            throw error; // Saltamos al catch para usar el JSON
        }

        console.log(`✅ Imagen ${id} servida desde Supabase`);
        return res.json(image);

    } catch (error) {
        // 2. RESPALDO LOCAL: Si falla la red o el registro no está en la nube
        const localImage = backupImages.find((img) => parseInt(img.id) === parseInt(req.params.id));
        
        if (localImage) {
            console.log(`📦 Imagen ${req.params.id} servida desde respaldo JSON`);
            return res.json(localImage);
        } else {
            return res.status(404).json({ message: 'Imagen no encontrada en ningún sistema' });
        }
    }
};

// ➡️ Controlador para actualizar una imagen por ID (Sincronizado con DB)
export const updateImage = async (req, res, backupImages) => { // Agregamos async
    const id = parseInt(req.params.id);
    const imageIndex = backupImages.findIndex(img => parseInt(img.id) === id);

    if (imageIndex === -1) {
        return res.status(404).json({ message: 'Imagen no encontrada' });
    }

    const { title, description } = req.body;

    try {
        // 1. Actualizar en Supabase
        const { error } = await supabase
            .from('productos')
            .update({ title: title, description: description })
            .eq('id', id);

        if (error) throw error;

        // 2. Actualizar en el respaldo local
        backupImages[imageIndex].title = title || backupImages[imageIndex].title;
        backupImages[imageIndex].description = description || backupImages[imageIndex].description;

        fs.writeFileSync(imageDatosPath, JSON.stringify(backupImages, null, 2), 'utf-8');

        res.status(200).json(backupImages[imageIndex]);
    } catch (error) {
        console.error("Error al actualizar:", error.message);
        res.status(500).json({ error: "No se pudo actualizar en la base de datos" });
    }
};

// ➡️ Controlador para eliminar una imagen por ID
export const deleteImage = async (req, res, backupImages) => {
    try {
        const id = parseInt(req.params.id);

        // 1. BUSQUEDA INICIAL: Localizamos el objeto para obtener el filename
        const imageToDelete = backupImages.find(img => img.id === id);

        if (!imageToDelete) {
            return res.status(404).json({ message: 'Imagen no encontrada en el registro' });
        }

        const fileName = imageToDelete.filename;

        // 2. BORRADO EN NOVAGRID (Storage): Quitamos el archivo físico
        const { error: storageError } = await supabase
            .storage
            .from('NovaGrid')
            .remove([fileName]);

        if (storageError) {
            console.warn("⚠️ Aviso: No se encontró el archivo en NovaGrid, pero seguiremos con la DB.");
        }

        // 3. BORRADO EN TABLA (Database): Quitamos la fila de 'productos'
        const { error: dbError } = await supabase
            .from('productos')
            .delete()
            .eq('id', id);

        if (dbError) throw dbError;

        // 4. LIMPIEZA LOCAL: Actualizamos el arreglo en memoria y el archivo JSON
        const imageIndex = backupImages.findIndex(img => img.id === id);
        backupImages.splice(imageIndex, 1);

        // Guardar cambios en el respaldo JSON
        fs.writeFileSync(imageDatosPath, JSON.stringify(backupImages, null, 2), 'utf-8');

        console.log(`✅ Éxito: Registro ${id} y archivo ${fileName} eliminados correctamente.`);
        res.status(200).json({ message: 'Imagen eliminada de la nube y del respaldo local' });

    } catch (error) {
        console.error("❌ Error crítico al eliminar:", error.message);
        res.status(500).json({ message: 'Error interno del servidor al eliminar' });
    }
};