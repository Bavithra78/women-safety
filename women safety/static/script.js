// Global state
let lastLatitude = null;
let lastLongitude = null;
let sosActive = false;
let mediaStream = null;
let unsafeStayTimer = null;
let audioMediaStream = null;
let mediaRecorder = null;
let audioChunks = [];
let recordingTimeoutId = null;
let recordingIntervalId = null;
const RECORDING_DURATION_MS = 30000; // 30 seconds

// Predefined unsafe areas (latitude, longitude, name)
const unsafeAreas = [
  { name: "Unsafe Zone 1", lat: 12.9716, lng: 77.5946 },
  { name: "Unsafe Zone 2", lat: 13.0827, lng: 80.2707 },
];

// Emergency contacts provided from backend on dashboard page
const EMERGENCY_CONTACT =
  (window && window.EMERGENCY_CONTACT) || {
    parentPhone: "",
    relativePhone: "",
  };

document.addEventListener("DOMContentLoaded", () => {
  const sosButton = document.getElementById("sosButton");
  if (!sosButton) {
    // Script is only fully used on dashboard; silently exit on other pages
    return;
  }

  sosButton.addEventListener("click", () => triggerSOS());

  const contactForm = document.getElementById("contactForm");
  if (contactForm) {
    contactForm.addEventListener("submit", onSaveContacts);
  }

  // Cache contacts in localStorage for calling
  try {
    if (EMERGENCY_CONTACT.parentPhone) {
      localStorage.setItem("parentPhone", EMERGENCY_CONTACT.parentPhone);
    }
    if (EMERGENCY_CONTACT.relativePhone) {
      localStorage.setItem("relativePhone", EMERGENCY_CONTACT.relativePhone);
    }
  } catch (e) {
    // localStorage might not be available (private mode etc.)
  }

  const callBtn = document.getElementById("callEmergencyBtn");
  if (callBtn) {
    callBtn.addEventListener("click", callEmergencyContact);
  }

  getLocation(); // Start live location tracking
  detectShake(); // Enable shake detection
  startVoiceDetection(); // Enable voice activation
});

/* ================================
 *  CORE SOS LOGIC
 * ================================ */

/**
 * Main SOS entry point. Called by SOS button or voice command "help".
 * 1. Get GPS location
 * 2. Start camera preview, audio recording, alarm
 * 3. Send location to backend
 * 4. After 5s send WhatsApp alert to parent & relative
 */
async function triggerSOS() {
  const statusEl = document.getElementById("statusMessage");
  if (!statusEl) return;

  statusEl.textContent = "Preparing SOS... getting location.";

  if (lastLatitude == null || lastLongitude == null) {
    try {
      const position = await getCurrentPositionPromise();
      updateLocation(position.coords.latitude, position.coords.longitude);
    } catch (err) {
      console.error("Error getting location for SOS:", err);
      statusEl.textContent = "Unable to get location. SOS not sent.";
      return;
    }
  }

  sosActive = true;
  statusEl.textContent = "SOS ACTIVE! Starting camera, recording & alerts...";

  startCamera();
  startAudioRecording();
  playAlarm();
  sendSOSRequestToServer();

  statusEl.textContent = "Emergency alert will be sent in 5 seconds...";
  setTimeout(() => {
    sendWhatsAppAlert();
  }, 5000);
}

function sendSOS() {
  triggerSOS();
}

/* ================================
 *  LOCATION HANDLING
 * ================================ */

function getLocation() {
  if (!navigator.geolocation) {
    console.warn("Geolocation not supported.");
    const statusEl = document.getElementById("statusMessage");
    if (statusEl) {
      statusEl.textContent = "Geolocation not supported by this browser.";
    }
    return;
  }

  // Watch position for live tracking
  navigator.geolocation.watchPosition(
    (position) => {
      const { latitude, longitude } = position.coords;
      updateLocation(latitude, longitude);
    },
    (error) => {
      console.error("Error in watchPosition:", error);
      const statusEl = document.getElementById("statusMessage");
      if (statusEl) {
        statusEl.textContent = "Unable to get live location.";
      }
    },
    {
      enableHighAccuracy: true,
      maximumAge: 5000,
      timeout: 10000,
    }
  );
}

function getCurrentPositionPromise() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("Geolocation not supported"));
      return;
    }

    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: true,
      timeout: 10000,
    });
  });
}

function updateLocation(latitude, longitude) {
  lastLatitude = latitude;
  lastLongitude = longitude;

  const latEl = document.getElementById("latValue");
  const lngEl = document.getElementById("lngValue");
  const statusEl = document.getElementById("statusMessage");

  if (latEl) latEl.textContent = latitude.toFixed(6);
  if (lngEl) lngEl.textContent = longitude.toFixed(6);
  if (statusEl) {
    statusEl.textContent = sosActive
      ? "SOS ACTIVE - Tracking your live location..."
      : "Live location updated.";
  }

  updateMap(latitude, longitude);
  checkUnsafeArea(latitude, longitude);
}

/* ================================
 *  MAP HANDLING
 * ================================ */

function updateMap(latitude, longitude) {
  const mapFrame = document.getElementById("mapFrame");
  if (!mapFrame) return;
  const url = `https://www.google.com/maps?q=${latitude},${longitude}&z=16&output=embed`;
  mapFrame.src = url;
}

/* ================================
 *  SHAKE DETECTION
 * ================================ */

function detectShake() {
  if (!window.DeviceMotionEvent) {
    console.warn("DeviceMotionEvent not supported.");
    return;
  }

  let lastShakeTime = 0;
  const SHAKE_THRESHOLD = 15; // m/s^2
  const SHAKE_INTERVAL = 1500; // ms

  window.addEventListener("devicemotion", (event) => {
    const acc = event.accelerationIncludingGravity;
    if (!acc) return;

    const accMagnitude = Math.sqrt(
      (acc.x || 0) * (acc.x || 0) +
        (acc.y || 0) * (acc.y || 0) +
        (acc.z || 0) * (acc.z || 0)
    );

    if (accMagnitude > SHAKE_THRESHOLD) {
      const now = Date.now();
      if (now - lastShakeTime > SHAKE_INTERVAL) {
        lastShakeTime = now;
        const statusEl = document.getElementById("statusMessage");
        if (statusEl) {
          statusEl.textContent =
            "Strong shaking detected! Triggering SOS...";
        }
        triggerSOS();
      }
    }
  });
}

/* ================================
 *  VOICE ACTIVATION
 * ================================ */

function startVoiceDetection() {
  const SpeechRecognition =
    window.SpeechRecognition || window.webkitSpeechRecognition;

  if (!SpeechRecognition) {
    console.warn("Web Speech API not supported.");
    return;
  }

  const recognition = new SpeechRecognition();
  recognition.continuous = true;
  recognition.interimResults = false;
  recognition.lang = "en-US";

  recognition.onresult = (event) => {
    const lastResult = event.results[event.results.length - 1];
    const transcript = lastResult[0].transcript.toLowerCase().trim();
    console.log("Voice detected:", transcript);

    if (
      transcript.includes("help") ||
      transcript.includes("help me") ||
      transcript.includes("danger")
    ) {
      const statusEl = document.getElementById("statusMessage");
      if (statusEl) {
        statusEl.textContent =
          'Voice "help" detected. Triggering SOS...';
      }
      triggerSOS();
    }
  };

  recognition.onerror = (event) => {
    console.warn("Speech recognition error:", event.error);
  };

  recognition.onend = () => {
    try {
      recognition.start();
    } catch (e) {
      // Ignore restart errors.
    }
  };

  try {
    recognition.start();
  } catch (e) {
    console.warn("Speech recognition start failed:", e);
  }
}

/* ================================
 *  CAMERA PREVIEW (SOS activation)
 * ================================ */

async function startCamera() {
  const videoEl = document.getElementById("cameraPreview");
  if (!videoEl) return;

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    console.warn("getUserMedia not supported.");
    return;
  }

  try {
    if (!mediaStream || mediaStream.getTracks().every((t) => t.readyState === "ended")) {
      mediaStream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: false,
      });
    }
    videoEl.srcObject = mediaStream;
  } catch (err) {
    console.error("Error starting camera preview:", err);
    const statusEl = document.getElementById("statusMessage");
    if (statusEl) {
      statusEl.textContent =
        "Could not start camera (permission denied?).";
    }
  }
}

/* ================================
 *  LOUD ALARM
 * ================================ */

function playAlarm() {
  const alarm = document.getElementById("alarmSound");
  if (!alarm) return;

  alarm
    .play()
    .then(() => {
      console.log("Alarm started.");
    })
    .catch((err) => {
      console.warn("Unable to play alarm automatically:", err);
    });
}

/* ================================
 *  BACKEND SOS API
 * ================================ */

function sendSOSRequestToServer() {
  if (lastLatitude == null || lastLongitude == null) return;

  fetch("/sos", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      latitude: lastLatitude,
      longitude: lastLongitude,
      timestamp: new Date().toISOString(),
    }),
  })
    .then((res) => res.json())
    .then((data) => {
      console.log("SOS sent to backend:", data);
      const statusEl = document.getElementById("statusMessage");
      if (statusEl) {
        statusEl.textContent = "SOS has been sent. Help is being notified.";
      }
    })
    .catch((err) => {
      console.error("Error sending SOS to backend:", err);
      const statusEl = document.getElementById("statusMessage");
      if (statusEl) {
        statusEl.textContent = "Error sending SOS to server.";
      }
    });
}

/* ================================
 *  UNSAFE AREA DETECTION
 * ================================ */

function checkUnsafeArea(currentLat, currentLng) {
  const unsafeMsgEl = document.getElementById("unsafeAreaMessage");
  if (!unsafeMsgEl) return;

  unsafeMsgEl.textContent = "";

  let closestArea = null;
  let closestDistance = Infinity;

  unsafeAreas.forEach((area) => {
    const distance = getDistanceMeters(
      currentLat,
      currentLng,
      area.lat,
      area.lng
    );
    if (distance < closestDistance) {
      closestDistance = distance;
      closestArea = area;
    }
  });

  const THRESHOLD_METERS = 500; // within 500m considered unsafe
  if (closestArea && closestDistance <= THRESHOLD_METERS) {
    unsafeMsgEl.textContent =
      "⚠ Unsafe Area Detected. Please stay alert.";

    // If user stays in unsafe area for more than X seconds, auto trigger SOS
    if (!unsafeStayTimer && !sosActive) {
      unsafeStayTimer = setTimeout(() => {
        const statusEl = document.getElementById("statusMessage");
        if (statusEl) {
          statusEl.textContent =
            "You are staying in an unsafe area. Automatically triggering SOS.";
        }
        triggerSOS();
      }, 15000); // 15 seconds stay
    }
  } else {
    unsafeMsgEl.textContent = "";
    if (unsafeStayTimer) {
      clearTimeout(unsafeStayTimer);
      unsafeStayTimer = null;
    }
  }
}

// Haversine distance in meters
function getDistanceMeters(lat1, lng1, lat2, lng2) {
  const R = 6371e3; // Earth radius in meters
  const toRad = (deg) => (deg * Math.PI) / 180;

  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const dPhi = toRad(lat2 - lat1);
  const dLambda = toRad(lng2 - lng1);

  const a =
    Math.sin(dPhi / 2) * Math.sin(dPhi / 2) +
    Math.cos(phi1) *
      Math.cos(phi2) *
      Math.sin(dLambda / 2) *
      Math.sin(dLambda / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return R * c;
}

/* ================================
 *  WHATSAPP EMERGENCY ALERT
 * ================================ */

function sendWhatsAppAlert() {
  if (lastLatitude == null || lastLongitude == null) {
    console.warn("No location for WhatsApp alert.");
    const statusEl = document.getElementById("statusMessage");
    if (statusEl) statusEl.textContent = "Location unavailable. Save contacts and try again.";
    return;
  }

  const mapLink = `https://www.google.com/maps?q=${lastLatitude},${lastLongitude}`;
  const message =
    "🚨 EMERGENCY ALERT!\n" +
    "I may be in danger. Please check my location immediately.\n" +
    mapLink;
  const encodedMessage = encodeURIComponent(message);

  if (EMERGENCY_CONTACT.parentPhone) {
    window.open(`https://wa.me/${EMERGENCY_CONTACT.parentPhone}?text=${encodedMessage}`, "_blank");
  }
  if (EMERGENCY_CONTACT.relativePhone) {
    window.open(`https://wa.me/${EMERGENCY_CONTACT.relativePhone}?text=${encodedMessage}`, "_blank");
  }

  const statusEl = document.getElementById("statusMessage");
  if (statusEl) statusEl.textContent = "WhatsApp alert sent to emergency contacts.";
}

function sendEmergencyMessage() {
  sendWhatsAppAlert();
}

/* ================================
 *  SAVE CONTACTS TO BACKEND
 * ================================ */

function onSaveContacts(event) {
  event.preventDefault();

  const parentInput = document.getElementById("parent_phone_input");
  const relativeInput = document.getElementById("relative_phone_input");
  const statusEl = document.getElementById("contactStatus");

  if (!parentInput || !relativeInput) return;

  const parent_phone = parentInput.value.trim();
  const relative_phone = relativeInput.value.trim();

  if (!parent_phone || !relative_phone) {
    if (statusEl) {
      statusEl.textContent = "Both phone numbers are required.";
    }
    return;
  }

  fetch("/save_contacts", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ parent_phone, relative_phone }),
  })
    .then((res) => res.json())
    .then((data) => {
      if (data.error) {
        if (statusEl) statusEl.textContent = data.error;
        return;
      }

      EMERGENCY_CONTACT.parentPhone = data.parent_phone;
      EMERGENCY_CONTACT.relativePhone = data.relative_phone;

      // Also update localStorage for calling feature
      try {
        localStorage.setItem("parentPhone", data.parent_phone);
        localStorage.setItem("relativePhone", data.relative_phone);
      } catch (e) {
        // Ignore storage errors
      }

      // Update display text
      const parentDisplay = document.getElementById("parentDisplay");
      const relativeDisplay = document.getElementById("relativeDisplay");
      if (parentDisplay) parentDisplay.textContent = data.parent_phone;
      if (relativeDisplay) relativeDisplay.textContent = data.relative_phone;

      if (statusEl) {
        statusEl.textContent = "Contacts saved successfully.";
      }
    })
    .catch((err) => {
      console.error("Error saving contacts:", err);
      if (statusEl) {
        statusEl.textContent = "Failed to save contacts.";
      }
    });
}

/* ================================
 *  EMERGENCY CALLING
 * ================================ */

function callEmergencyContact() {
  let parent = "";
  let relative = "";

  try {
    parent = localStorage.getItem("parentPhone") || "";
    relative = localStorage.getItem("relativePhone") || "";
  } catch (e) {
    // localStorage might be unavailable; fall back to JS variables
    parent = EMERGENCY_CONTACT.parentPhone || "";
    relative = EMERGENCY_CONTACT.relativePhone || "";
  }

  if (!parent && EMERGENCY_CONTACT.parentPhone) {
    parent = EMERGENCY_CONTACT.parentPhone;
  }
  if (!relative && EMERGENCY_CONTACT.relativePhone) {
    relative = EMERGENCY_CONTACT.relativePhone;
  }

  if (!parent && !relative) {
    const contactStatus = document.getElementById("contactStatus");
    if (contactStatus) {
      contactStatus.textContent =
        "No emergency contact numbers available for calling.";
    }
    console.warn("No emergency contact numbers set for calling.");
    return;
  }

  let targetNumber = parent || relative;

  // If both numbers exist, let user choose which to call
  if (parent && relative) {
    const useParent = window.confirm(
      "Call parent number? Click Cancel to call relative number."
    );
    targetNumber = useParent ? parent : relative;
  }

  // Trigger phone dialer (works on supported mobile browsers)
  window.location.href = "tel:" + targetNumber;
}

/* ================================
 *  AUDIO EVIDENCE RECORDING
 * ================================ */

async function startAudioRecording() {
  const statusEl = document.getElementById("recordingStatus");
  const timerEl = document.getElementById("recordingTimer");
  const downloadBtn = document.getElementById("downloadEvidenceBtn");

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    console.warn("getUserMedia (audio) not supported.");
    if (statusEl) {
      statusEl.textContent =
        "Audio recording is not supported in this browser.";
    }
    return;
  }

  // Clear any previous state
  if (mediaRecorder && mediaRecorder.state !== "inactive") {
    try {
      mediaRecorder.stop();
    } catch (e) {
      // ignore
    }
  }
  if (audioMediaStream) {
    audioMediaStream.getTracks().forEach((t) => t.stop());
  }
  if (recordingTimeoutId) {
    clearTimeout(recordingTimeoutId);
    recordingTimeoutId = null;
  }
  if (recordingIntervalId) {
    clearInterval(recordingIntervalId);
    recordingIntervalId = null;
  }

  audioChunks = [];

  try {
    audioMediaStream = await navigator.mediaDevices.getUserMedia({
      audio: true,
    });
  } catch (err) {
    console.error("Microphone permission denied or error:", err);
    if (statusEl) {
      statusEl.textContent =
        "Unable to access microphone. Audio evidence not recorded.";
    }
    return;
  }

  try {
    mediaRecorder = new MediaRecorder(audioMediaStream);
  } catch (err) {
    console.error("Error creating MediaRecorder:", err);
    if (statusEl) {
      statusEl.textContent =
        "Audio recording not available in this browser.";
    }
    return;
  }

  mediaRecorder.ondataavailable = (event) => {
    if (event.data && event.data.size > 0) {
      audioChunks.push(event.data);
    }
  };

  mediaRecorder.onstop = () => {
    // Stop microphone stream
    if (audioMediaStream) {
      audioMediaStream.getTracks().forEach((t) => t.stop());
      audioMediaStream = null;
    }

    const blob = new Blob(audioChunks, { type: "audio/webm" });
    const url = URL.createObjectURL(blob);

    if (downloadBtn) {
      downloadBtn.disabled = false;
      downloadBtn.textContent = "Download Audio Evidence";
      downloadBtn.onclick = () => {
        const a = document.createElement("a");
        a.href = url;
        a.download = "evidence_audio.webm";
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      };
    }

    if (statusEl) {
      statusEl.textContent = "Audio recording finished. Evidence is ready.";
      statusEl.classList.remove("recording-indicator");
    }

    if (timerEl) {
      timerEl.textContent = "00:30 / 00:30";
    }
  };

  // Start recording
  mediaRecorder.start();

  if (statusEl) {
    statusEl.textContent = "🔴 Recording Audio Evidence...";
    statusEl.classList.add("recording-indicator");
  }

  if (downloadBtn) {
    downloadBtn.disabled = true;
    downloadBtn.textContent = "Recording...";
  }

  // Timer UI
  const startTime = Date.now();
  if (timerEl) {
    timerEl.textContent = "00:00 / 00:30";
  }

  recordingIntervalId = setInterval(() => {
    const elapsed = Date.now() - startTime;
    const seconds = Math.min(30, Math.floor(elapsed / 1000));
    const secDisplay = seconds.toString().padStart(2, "0");
    if (timerEl) {
      timerEl.textContent = `00:${secDisplay} / 00:30`;
    }
  }, 1000);

  // Stop recording after 30 seconds
  recordingTimeoutId = setTimeout(() => {
    stopAudioRecording();
  }, RECORDING_DURATION_MS);
}

function stopAudioRecording() {
  const statusEl = document.getElementById("recordingStatus");

  // Clear timers
  if (recordingTimeoutId) {
    clearTimeout(recordingTimeoutId);
    recordingTimeoutId = null;
  }
  if (recordingIntervalId) {
    clearInterval(recordingIntervalId);
    recordingIntervalId = null;
  }

  // Stop recorder if active
  if (mediaRecorder && mediaRecorder.state === "recording") {
    try {
      mediaRecorder.stop();
    } catch (e) {
      console.error("Error stopping MediaRecorder:", e);
      if (statusEl) {
        statusEl.textContent =
          "Error while stopping audio recording.";
        statusEl.classList.remove("recording-indicator");
      }
    }
  }
}
