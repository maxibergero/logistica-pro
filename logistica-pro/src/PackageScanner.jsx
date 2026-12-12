import { useEffect, useMemo, useRef, useState } from "react";
import { Scanner, outline, useDevices } from "@yudiel/react-qr-scanner";
import { BarcodeDetector } from "barcode-detector/ponyfill";
import { createWorker } from "tesseract.js";

const SCANNER_FORMATS = [
  "qr_code",
  "code_128",
  "code_39",
  "code_93",
  "ean_13",
  "ean_8",
  "itf",
  "upc_a",
  "upc_e",
  "data_matrix",
  "pdf417",
  "aztec",
  "codabar"
];

function getCameraErrorMessage(error) {
  switch (error?.kind) {
    case "permission-denied":
      return "Permiso de cámara denegado. Habilitalo en el navegador para escanear.";
    case "no-camera":
      return "No se detectó ninguna cámara disponible en este dispositivo.";
    case "in-use":
      return "La cámara está siendo usada por otra aplicación.";
    case "insecure-context":
      return "La cámara requiere HTTPS o localhost para funcionar.";
    case "unsupported":
      return "Este navegador no permite acceder a la cámara.";
    default:
      return "No se pudo abrir la cámara. Revisá los permisos o probá cargando una imagen.";
  }
}

export default function PackageScanner({ onClose, onResult }) {
  const scannerRef = useRef(null);
  const usbInputRef = useRef(null);
  const fileInputRef = useRef(null);
  const devices = useDevices();

  const [selectedDeviceId, setSelectedDeviceId] = useState("");
  const [paused, setPaused] = useState(false);
  const [tracking, setTracking] = useState("");
  const [usbCode, setUsbCode] = useState("");
  const [recipient, setRecipient] = useState("");
  const [address, setAddress] = useState("");
  const [phone, setPhone] = useState("");
  const [rawText, setRawText] = useState("");
  const [loadingOCR, setLoadingOCR] = useState(false);
  const [loadingImageScan, setLoadingImageScan] = useState(false);
  const [message, setMessage] = useState("Iniciando cámara...");
  const [cameraReady, setCameraReady] = useState(false);

  const constraints = useMemo(
    () =>
      selectedDeviceId
        ? { deviceId: { exact: selectedDeviceId } }
        : { facingMode: "environment" },
    [selectedDeviceId]
  );

  const scannerComponents = useMemo(
    () => ({
      finder: true,
      torch: true,
      zoom: true,
      tracker: outline
    }),
    []
  );

  const scannerStyles = useMemo(
    () => ({
      container: {
        width: "100%",
        maxHeight: "320px",
        borderRadius: "10px",
        overflow: "hidden",
        background: "#000"
      },
      video: {
        width: "100%",
        maxHeight: "320px",
        objectFit: "cover"
      }
    }),
    []
  );

  // DETECTAR CUÁNDO EL VIDEO DEL ESCÁNER TIENE IMAGEN LISTA PARA OCR
  useEffect(() => {
    let cleanupVideo = null;
    let pollId = null;

    function attachVideoListeners(video) {
      const markReady = () => {
        if (video.videoWidth > 0) {
          setCameraReady(true);
          setMessage(current =>
            current === "Iniciando cámara..."
              ? "Cámara activa. Apuntá al código de barras o QR."
              : current
          );
        }
      };

      const markNotReady = () => setCameraReady(false);

      video.addEventListener("loadeddata", markReady);
      video.addEventListener("playing", markReady);
      video.addEventListener("emptied", markNotReady);
      markReady();

      cleanupVideo = () => {
        video.removeEventListener("loadeddata", markReady);
        video.removeEventListener("playing", markReady);
        video.removeEventListener("emptied", markNotReady);
      };
    }

    const initialVideo = scannerRef.current?.getVideoElement();
    if (initialVideo) {
      attachVideoListeners(initialVideo);
    } else {
      pollId = setInterval(() => {
        const video = scannerRef.current?.getVideoElement();
        if (video) {
          clearInterval(pollId);
          pollId = null;
          attachVideoListeners(video);
        }
      }, 150);
    }

    return () => {
      if (pollId) clearInterval(pollId);
      cleanupVideo?.();
    };
  }, [selectedDeviceId]);

  function handleCameraScan(detectedCodes) {
    const match = detectedCodes?.find(item => item?.rawValue?.trim());
    if (!match) return;

    const code = match.rawValue.trim();
    setTracking(code);
    setMessage(`¡Código detectado (${match.format || "código"}): ${code}`);
  }

  function handleCameraError(error) {
    setCameraReady(false);
    setMessage(getCameraErrorMessage(error));
  }

  // ESCANEO DE IMAGEN CON BARCODE-DETECTOR
  async function handleImageScan(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    setLoadingImageScan(true);
    setMessage("Analizando imagen con barcode-detector...");

    let bitmap = null;
    try {
      const detector = new BarcodeDetector({ formats: SCANNER_FORMATS });
      bitmap = await createImageBitmap(file);
      const detected = await detector.detect(bitmap);
      const match = detected?.find(item => item?.rawValue?.trim());

      if (match) {
        const code = match.rawValue.trim();
        setTracking(code);
        setMessage(`¡Código detectado en la imagen (${match.format || "código"}): ${code}`);
      } else {
        setMessage("No se encontró ningún código QR o de barras en la imagen.");
      }
    } catch {
      setMessage("No se pudo analizar la imagen seleccionada.");
    } finally {
      bitmap?.close();
      setLoadingImageScan(false);
    }
  }

  // LECTOR USB: RECIBE EL CÓDIGO COMO SI FUERA UN TECLADO
  function activateUSBReader() {
    usbInputRef.current?.focus();
    setMessage("Lector USB activado. Escaneá la etiqueta.");
  }

  function handleUSBKeyDown(e) {
    if (e.key === "Enter") {
      e.preventDefault();

      const code = usbCode.trim();

      if (code) {
        setTracking(code);
        setUsbCode("");
        setMessage("¡Código leído por el lector USB!");
      }
    }
  }

  // RECONOCIMIENTO DE TEXTO DE LA ETIQUETA
  async function readLabelText() {
    const video = scannerRef.current?.getVideoElement();
    if (!video || !video.videoWidth) {
      setMessage("Esperá a que la cámara esté lista.");
      return;
    }

    setLoadingOCR(true);
    setMessage("Leyendo el texto de la etiqueta...");

    let worker;

    try {
      const canvas = document.createElement("canvas");

      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;

      const context = canvas.getContext("2d");

      context.drawImage(video, 0, 0, canvas.width, canvas.height);

      worker = await createWorker("spa");

      const result = await worker.recognize(canvas);
      const text = result.data.text || "";

      setRawText(text);

      const lines = text
        .split("\n")
        .map(line => line.trim())
        .filter(Boolean);

      const phoneMatch = text.match(
        /(?:\+?54\s?)?(?:\d{2,4}[\s-]?)?\d{6,8}/
      );

      const recipientLine = lines.find(line =>
        /destinatario|recibe|nombre|cliente/i.test(line)
      );

      const addressLine = lines.find(line =>
        /direcci[oó]n|domicilio|calle|av\.|avenida/i.test(line)
      );

      if (recipientLine) {
        setRecipient(
          recipientLine
            .replace(/destinatario|recibe|nombre|cliente|[:-]/gi, "")
            .trim()
        );
      }

      if (addressLine) {
        setAddress(
          addressLine
            .replace(/direcci[oó]n|domicilio|calle|[:-]/gi, "")
            .trim()
        );
      }

      if (phoneMatch) {
        setPhone(phoneMatch[0].trim());
      }

      setMessage("Lectura terminada. Revisá los datos antes de utilizarlos.");
    } catch {
      setMessage("No se pudo reconocer el texto. Probá acercando la etiqueta.");
    } finally {
      if (worker) {
        await worker.terminate();
      }

      setLoadingOCR(false);
    }
  }

  // ENVIAR DATOS A LOGÍSTICA PRO
  function confirmData() {
    if (!tracking.trim()) {
      setMessage("Primero tenés que leer o ingresar un código de seguimiento.");
      return;
    }

    onResult({
      tracking: tracking.trim(),
      recipient: recipient.trim(),
      address: address.trim(),
      phone: phone.trim(),
      zone: ""
    });
  }

  const inputStyle = {
    width: "100%",
    padding: "11px",
    marginTop: "5px",
    marginBottom: "12px",
    borderRadius: "7px",
    border: "1px solid #334155",
    background: "#111827",
    color: "white",
    boxSizing: "border-box"
  };

  const labelStyle = {
    display: "block",
    color: "#cbd5e1",
    fontSize: "13px",
    fontWeight: "600"
  };

  const buttonStyle = {
    width: "100%",
    padding: "13px",
    border: 0,
    borderRadius: "8px",
    color: "white",
    fontWeight: "bold",
    cursor: "pointer",
    marginBottom: "10px"
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 9999,
        background: "rgba(0,0,0,0.92)",
        display: "flex",
        justifyContent: "center",
        alignItems: "center",
        padding: "15px",
        overflowY: "auto"
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: "550px",
          background: "#172033",
          color: "white",
          borderRadius: "14px",
          padding: "18px",
          margin: "auto"
        }}
      >
        <h2 style={{ marginTop: 0 }}>📦 Escanear etiqueta</h2>

        {/* LECTOR USB */}
        <div
          style={{
            background: "#0f172a",
            padding: "13px",
            borderRadius: "10px",
            marginBottom: "15px"
          }}
        >
          <h3 style={{ marginTop: 0 }}>🔌 Lector de códigos USB</h3>

          <p style={{ fontSize: "13px", color: "#cbd5e1" }}>
            Conectá el lector USB a la computadora y activalo antes de escanear.
          </p>

          <input
            ref={usbInputRef}
            type="text"
            value={usbCode}
            onChange={e => setUsbCode(e.target.value)}
            onKeyDown={handleUSBKeyDown}
            placeholder="Esperando código del lector USB..."
            style={inputStyle}
          />

          <button
            type="button"
            onClick={activateUSBReader}
            style={{
              ...buttonStyle,
              background: "#7c3aed",
              marginBottom: 0
            }}
          >
            Activar lector USB
          </button>
        </div>

        {/* CÁMARA */}
        <h3>📷 Escáner con cámara</h3>

        {devices.length > 1 && (
          <label style={labelStyle}>
            Seleccionar cámara
            <select
              value={selectedDeviceId}
              onChange={e => {
                setCameraReady(false);
                setSelectedDeviceId(e.target.value);
              }}
              style={inputStyle}
            >
              <option value="">Cámara trasera automática</option>
              {devices.map((device, index) => (
                <option key={device.deviceId || index} value={device.deviceId}>
                  {device.label || `Cámara ${index + 1}`}
                </option>
              ))}
            </select>
          </label>
        )}

        <Scanner
          ref={scannerRef}
          onScan={handleCameraScan}
          onError={handleCameraError}
          formats={SCANNER_FORMATS}
          constraints={constraints}
          paused={paused}
          allowMultiple
          scanDelay={600}
          components={scannerComponents}
          styles={scannerStyles}
        />

        <p
          style={{
            color: "#93c5fd",
            fontSize: "13px",
            marginTop: "10px"
          }}
        >
          {message}
        </p>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            gap: "10px",
            marginBottom: "10px"
          }}
        >
          <button
            type="button"
            onClick={() => setPaused(current => !current)}
            style={{
              ...buttonStyle,
              background: "#334155",
              marginBottom: 0
            }}
          >
            {paused ? "▶ Reanudar cámara" : "⏸ Pausar cámara"}
          </button>

          <button
            type="button"
            disabled={loadingImageScan}
            onClick={() => fileInputRef.current?.click()}
            style={{
              ...buttonStyle,
              background: "#0284c7",
              opacity: loadingImageScan ? 0.6 : 1,
              marginBottom: 0
            }}
          >
            {loadingImageScan ? "Analizando..." : "🖼 Escanear imagen"}
          </button>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          onChange={handleImageScan}
          style={{ display: "none" }}
        />

        <button
          type="button"
          onClick={readLabelText}
          disabled={!cameraReady || loadingOCR}
          style={{
            ...buttonStyle,
            background: "#2563eb",
            opacity: !cameraReady || loadingOCR ? 0.6 : 1
          }}
        >
          {loadingOCR ? "Leyendo etiqueta..." : "Leer texto de la etiqueta"}
        </button>

        {/* DATOS RECONOCIDOS */}
        <h3>Datos reconocidos</h3>

        <label style={labelStyle}>
          Código de seguimiento
          <input
            style={inputStyle}
            value={tracking}
            onChange={e => setTracking(e.target.value)}
            placeholder="Código de barras o QR"
          />
        </label>

        <label style={labelStyle}>
          Destinatario
          <input
            style={inputStyle}
            value={recipient}
            onChange={e => setRecipient(e.target.value)}
            placeholder="Nombre del destinatario"
          />
        </label>

        <label style={labelStyle}>
          Dirección
          <input
            style={inputStyle}
            value={address}
            onChange={e => setAddress(e.target.value)}
            placeholder="Dirección del envío"
          />
        </label>

        <label style={labelStyle}>
          Teléfono
          <input
            style={inputStyle}
            value={phone}
            onChange={e => setPhone(e.target.value)}
            placeholder="Teléfono"
          />
        </label>

        {rawText && (
          <details style={{ marginBottom: "15px" }}>
            <summary
              style={{
                cursor: "pointer",
                color: "#93c5fd"
              }}
            >
              Ver todo el texto reconocido
            </summary>

            <textarea
              value={rawText}
              onChange={e => setRawText(e.target.value)}
              rows={5}
              style={inputStyle}
            />
          </details>
        )}

        {/* CONFIRMAR */}
        <button
          type="button"
          onClick={confirmData}
          style={{
            ...buttonStyle,
            background: "#16a34a"
          }}
        >
          Usar estos datos
        </button>

        {/* CANCELAR */}
        <button
          type="button"
          onClick={onClose}
          style={{
            width: "100%",
            padding: "12px",
            border: "1px solid #64748b",
            borderRadius: "8px",
            background: "transparent",
            color: "white",
            cursor: "pointer"
          }}
        >
          Cancelar
        </button>
      </div>
    </div>
  );
}
