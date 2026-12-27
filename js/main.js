/**
 * PuniTools / PuniLive — JavaScript Principal
 * Gestión de los 3 planes (1 día, 7 días, 30 días) con paypal.me/etpunisher,
 * Discord oficial, catálogo de juegos y modales interactivos.
 */

const PUNITOOLS_CONFIG = {
  // Enlace oficial de descarga directa para PuniLive v2.8.1
  executableDownloadUrl: "https://github.com/sebasjoa/PuniLive/releases/download/v2.8.1/PuniLive.exe",

  // Servidor oficial de Discord
  discordUrl: "https://discord.gg/WTdwjTfB2F",

  // 3 Planes oficiales con paypal.me/etpunisher
  plans: {
    dia1: {
      name: "Pase 1 Día",
      duration: "24 Horas de Acceso Total",
      price: "$2.00 USD",
      oldPrice: "",
      discount: "",
      url: "https://www.paypal.com/paypalme/etpunisher/2"
    },
    dias7: {
      name: "Pase 7 Días",
      duration: "7 Días de Acceso Total",
      price: "$8.00 USD",
      oldPrice: "$14.00 USD",
      discount: "🔥 40% OFF · Ahorra $6.00 USD",
      url: "https://www.paypal.com/paypalme/etpunisher/8"
    },
    dias30: {
      name: "Pase 30 Días VIP",
      duration: "30 Días de Acceso Total",
      price: "$24.00 USD",
      oldPrice: "$60.00 USD",
      discount: "💎 60% OFF · Solo $0.80 / día",
      url: "https://www.paypal.com/paypalme/etpunisher/24"
    }
  }
};

// Base de datos de juegos oficiales
const GAMES_DATABASE = {
  demolicion: {
    name: "Demolición vs Construcción 3D",
    version: "v1.5.3",
    category: "3D · Físicas · Guerra de Bandos",
    summary: "Meta inicial de 500 pisos (ajustable de 100 a 1000). Tu transmisión se divide en dos bandos en tiempo real: los constructores levantan la torre y los demoledores lanzan ataques.",
    powers: [
      { title: "Construir +1 a +1000 Pisos", trigger: "Likes y Regalos pequeños" },
      { title: "Héroe Constructor con Jetpack", trigger: "Gorra / Regalo TikTok" },
      { title: "Escudo Protector de Pisos", trigger: "Dona / Regalo TikTok" },
      { title: "Bola Demoledora y Bombas TNT", trigger: "Rosa / Regalo TikTok" },
      { title: "Taladro Perforador Gigante", trigger: "Pesas / Regalo TikTok" },
      { title: "Lluvia de Meteoritos y Agujero Negro", trigger: "León / Galaxia" }
    ]
  },
  puniride: {
    name: "PuniRide",
    version: "v1.0.0",
    category: "2D Racing · Física de Saltos · Nitro",
    summary: "Motocross 2D con cuatro biomas diferentes, física de saltos en rampas, nitro explosivo, cohete acumulativo, ave fénix y más de 10 acciones asignables.",
    powers: [
      { title: "Nitro Impulso y Saltos Extremos", trigger: "Rosa o Ráfaga de Likes" },
      { title: "Cohete Acumulativo de Velocidad", trigger: "Dona / Regalo TikTok" },
      { title: "Despertar del Ave Fénix Radiante", trigger: "Regalo Especial" },
      { title: "Cambio de Bioma en Vivo", trigger: "Comentario o Reto" },
      { title: "Super Salto en Rampa Gigante", trigger: "Gorra / Regalo TikTok" },
      { title: "Modo Fuego Imparable", trigger: "Galaxia / León" }
    ]
  },
  defensa2d: {
    name: "PunitoolsLive Defensa 2D",
    version: "v1.0.0",
    category: "Arcade · Tower Defense · Estrategia",
    summary: "Adaptación arcade de defensa de base. Tu audiencia defiende o asedia la fortaleza invocando guerreros, magos, arqueros y agujeros negros con sus regalos.",
    powers: [
      { title: "Invocar Arquero o Guerrero", trigger: "Likes o Comentarios" },
      { title: "Mago de Fuego y Rayos", trigger: "Rosa / Regalo TikTok" },
      { title: "Reparar la Muralla Principal", trigger: "Ráfaga de Likes" },
      { title: "Tormenta Defensiva Mágica", trigger: "Dona / Regalo TikTok" },
      { title: "Invocar Agujero Negro", trigger: "Regalo Especial" },
      { title: "Dragón Colosal en Pantalla", trigger: "León / Regalo VIP" }
    ]
  }
};

document.addEventListener("DOMContentLoaded", () => {
  // Enlazar botones de descarga al ejecutable
  document.querySelectorAll(".js-download-exe").forEach((link) => {
    link.setAttribute("href", PUNITOOLS_CONFIG.executableDownloadUrl);
  });

  // Enlazar botones de Discord
  document.querySelectorAll(".js-discord-link").forEach((link) => {
    link.setAttribute("href", PUNITOOLS_CONFIG.discordUrl);
    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noopener");
  });

  // Menú móvil
  const mobileToggle = document.getElementById("mobileToggle");
  const mainNav = document.getElementById("mainNav");
  if (mobileToggle && mainNav) {
    mobileToggle.addEventListener("click", () => {
      mainNav.classList.toggle("open");
    });

    // Cerrar menú al hacer clic en enlaces en móvil
    mainNav.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", () => {
        mainNav.classList.remove("open");
      });
    });
  }

  // Inicializar Carrusel Estilo Steam con Videos YouTube Inline
  initSteamCarousel();

  // Acordeón de FAQ
  document.querySelectorAll(".faq-question").forEach((btn) => {
    btn.addEventListener("click", () => {
      const parent = btn.closest(".faq-item");
      if (!parent) return;
      const isOpen = parent.classList.contains("open");
      document.querySelectorAll(".faq-item").forEach((el) => el.classList.remove("open"));
      if (!isOpen) {
        parent.classList.add("open");
      }
    });
  });
});

// Modal de Poderes de Juego
window.openGameModal = function (gameKey) {
  const modal = document.getElementById("gameModal");
  const titleEl = document.getElementById("gameModalTitle");
  const bodyEl = document.getElementById("gameModalBody");
  if (!modal || !titleEl || !bodyEl) return;

  const g = GAMES_DATABASE[gameKey];
  if (!g) return;

  titleEl.textContent = `${g.name} (${g.version})`;
  bodyEl.innerHTML = `
    <div style="display:inline-block; background:rgba(255,87,34,0.12); color:#ff5722; font-size:11px; font-weight:700; padding:3px 10px; border-radius:4px; margin-bottom:12px;">
      ${g.category}
    </div>
    <p style="color:#9da4b8; font-size:13.5px; line-height:1.6; margin-bottom:18px;">${g.summary}</p>
    <h4 style="font-family:var(--font-title); font-size:14px; color:#ffffff; margin-bottom:8px;">
      Acciones y Poderes que Activa tu Audiencia:
    </h4>
    <div class="powers-list">
      ${g.powers
        .map(
          (p) => `
        <div class="power-box">
          <strong>${p.title}</strong>
          <span>Activa con: ${p.trigger}</span>
        </div>
      `
        )
        .join("")}
    </div>
    <p style="font-size:12px; color:#a1a8c0; margin-top:14px;">
      🚀 <em>Tu suscripción incluye automáticamente acceso a este y a todos los nuevos juegos que estamos desarrollando continuamente.</em>
    </p>
    <div style="margin-top:20px; display:flex; gap:12px; flex-wrap:wrap;">
      <a href="${PUNITOOLS_CONFIG.executableDownloadUrl}" download class="btn-primary js-download-exe" style="flex:1;">
        Descargar PuniLive v2.8.1 (.exe)
      </a>
      <button type="button" class="btn-secondary" onclick="closeModal('gameModal')">
        Cerrar
      </button>
    </div>
  `;

  modal.classList.add("active");
};

// Modal de Pago con PayPal - Explicativo con instrucciones claras de entrega
window.openPayPalModal = function (planKey) {
  const modal = document.getElementById("payPalModal");
  const titleEl = document.getElementById("payPalModalTitle");
  const bodyEl = document.getElementById("payPalModalBody");
  if (!modal || !titleEl || !bodyEl) return;

  const plan = PUNITOOLS_CONFIG.plans[planKey];
  if (!plan) return;

  titleEl.innerHTML = `<span style="color:var(--accent-red); font-size:18px;">🛒</span> Finalizar Compra: ${plan.name}`;
  
  bodyEl.innerHTML = `
    <div class="paypal-modal-wrapper">
      <!-- Tarjeta Resumen del Plan -->
      <div class="paypal-summary-card">
        ${plan.discount ? `<div class="paypal-summary-badge">${plan.discount}</div>` : ""}
        <h4 class="paypal-summary-title">${plan.name}</h4>
        <div class="paypal-summary-price">
          ${plan.oldPrice ? `<span class="paypal-price-old">${plan.oldPrice}</span>` : ""}
          <span class="paypal-price-current">${plan.price}</span>
        </div>
        <p class="paypal-summary-duration">⚡ ${plan.duration}</p>
      </div>

      <!-- Pasos Explicativos de Activación -->
      <div class="paypal-steps-card">
        <h5 class="paypal-steps-header">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>
          ¿Cómo funciona el proceso de entrega de tu licencia?
        </h5>

        <div class="paypal-step-row">
          <div class="paypal-step-badge">1</div>
          <div class="paypal-step-text">
            <strong>Pago Seguro vía PayPal</strong>
            <p>Al pulsar el botón inferior serás redirigido a la pasarela oficial de <strong>PayPal.Me</strong> para completar tu pago de <strong>${plan.price}</strong>.</p>
          </div>
        </div>

        <div class="paypal-step-row highlight">
          <div class="paypal-step-badge">2</div>
          <div class="paypal-step-text">
            <strong>Envío de tu Clave al Correo de tu PayPal</strong>
            <p>Tu código de licencia de activación será enviado directamente a la <strong>dirección de correo asociada a la cuenta de PayPal</strong> con la que realices el pago. <em>(Revisa también tu bandeja de Spam o correo no deseado)</em>.</p>
          </div>
        </div>

        <div class="paypal-step-row">
          <div class="paypal-step-badge">3</div>
          <div class="paypal-step-text">
            <strong>¿Entrega Inmediata o Soporte 24/7?</strong>
            <p>Si deseas acelerar la activación al instante o tienes cualquier duda, únete a nuestro <strong>Discord Oficial</strong> y envía tu comprobante.</p>
          </div>
        </div>
      </div>

      <!-- Acciones de Navegación -->
      <div class="paypal-modal-actions">
        <a href="${plan.url}" target="_blank" rel="noopener" class="btn-primary btn-paypal-direct">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M20.067 8.478c.492.88.556 2.014.3 3.327-.74 3.806-3.27 5.76-7.53 5.76h-2.1c-.42 0-.77.31-.84.72l-.76 4.81-.22 1.39c-.04.26-.26.45-.52.45H4.29c-.31 0-.55-.28-.5-.59l2.76-17.5c.05-.31.32-.54.64-.54h6.81c2.4 0 4.2.51 5.37 1.54.34.29.62.64.7 1.04z"/></svg>
          <span>Continuar a PayPal para Pagar (${plan.price})</span>
        </a>

        <a href="${PUNITOOLS_CONFIG.discordUrl}" target="_blank" rel="noopener" class="btn-discord" style="width:100%; text-align:center; justify-content:center;">
          Accede a nuestro Servidor de Discord
        </a>

        <button type="button" class="btn-modal-cancel" onclick="closeModal('payPalModal')">
          ← Volver a los planes
        </button>
      </div>
    </div>
  `;

  modal.classList.add("active");
};

window.closeModal = function (modalId) {
  const modal = document.getElementById(modalId);
  if (modal) modal.classList.remove("active");
};

window.addEventListener("click", (e) => {
  if (e.target && e.target.classList && e.target.classList.contains("modal-backdrop")) {
    e.target.classList.remove("active");
  }
});

// Playlist oficial de YouTube — Juegos de PuniLive (ordenados del más nuevo al más viejo)
const STEAM_GAMES_PLAYLIST = [
  {
    videoId: "pMNLD7eDWuk",
    title: "Puni Marte",
    description: "Los países compiten por conquistar Marte. Escribe tu país en el chat y cada regalo lanza un ataque que pinta tu bandera sobre el planeta, desde un cohete explorador hasta el Titán de Marte."
  },
  {
    videoId: "mxwLUTL0r74",
    title: "PUNI GTA VI · Interactivo",
    description: "Conecta TikTok Live en tiempo real con nuestra dinámica interactiva de GTA. Autos aleatorios, NPCs, armas, super salto, cambios de ropa y caos total controlado por tu público."
  },
  {
    videoId: "UBP7suk_l78",
    title: "Puni Barber Shop",
    description: "Simulador de limpieza 3D en primera persona dentro de una megabarbería. Aspira todo el cabello del piso y mantenlo limpio 10 segundos para ganar mientras héroes y villanos intervienen."
  },
  {
    videoId: "tuO0ekJhrdY",
    title: "Puni Trituradora",
    description: "Tritura todos los vehículos del depósito con una máquina gigante de seis ruedas. El chat llena el mapa de autos y aviones o te ayuda con megaimán, Triturazaurus y el Titán."
  },
  {
    videoId: "37LXP7TiuVw",
    title: "Puni Hidrolavadora",
    description: "Limpia una villa de dos plantas con tu hidrolavadora y jetpack mientras tu público decide si ayudarte con bomberos y tornados o ensuciarla con volcanes y meteoritos."
  },
  {
    videoId: "0Cmvus6XABQ",
    title: "PuniRascacielos",
    description: "Construye un rascacielos de 100 pisos colgado de una góndola. Los héroes del chat levantan pisos con grúas y helicópteros mientras los villanos intentan derribarlo."
  },
  {
    videoId: "Amsd-imLSWc",
    title: "Puni Aspiradora",
    description: "Bahía 3D con tres mapas (tropical, ártico y desierto). Vacía 50 millones de litros para ganar mientras los héroes te ayudan con agujero negro y Zeus y los villanos envían tsunamis y Poseidón."
  },
  {
    videoId: "KcPOm6rKJiY",
    title: "Puni Market",
    description: "Empuja una fregadora industrial por un hipermercado 3D y limpia montañas de basura por capas mientras el público manda carritos, camiones de volteo, cuadrillas de limpieza o a la gigante Doña Puni."
  },
  {
    videoId: "jA0zdO93i9w",
    title: "Puni Béisbol",
    description: "Poda el césped del Estadio del Caribe en 3D y defiende la cuenta contra el caos del chat para conseguir la victoria."
  },
  {
    videoId: "YcJ8U-fjm6Q",
    title: "PuniRing · Arena Reborn",
    description: "Batalla campal de boxeadores con cabeza de emoji. Tus espectadores comentan un emoji para entrar al ring con seis habilidades y ranking por eliminaciones."
  },
  {
    videoId: "qmn0SXQS3-U",
    title: "PuniEmoji Race",
    description: "Carreras 3D de emojis para TikTok LIVE. Cada espectador compite con su propio emoji, nombre y foto de perfil; gana quien complete más vueltas."
  },
  {
    videoId: "uc-FjIUnIF8",
    title: "PuniCastillos · Guerra de Países",
    description: "Defiende tu castillo con regalos de TikTok LIVE y elige tu equipo por chat. Invoca tropas y poderes en tiempo real para dominar la arena."
  },
  {
    videoId: "2J8P2gCqE5E",
    title: "PuniMower",
    description: "Conduce una podadora en 3D y defiende el campo limpio. Tu comunidad en directo puede ayudarte a cortar más rápido o volver a sembrar la parcela."
  },
  {
    videoId: "dtEYtGd4Kz8",
    title: "Monster Caos · Guerra de Países",
    description: "Carrera de países en Monster Arena. Los comentarios suman y apoyan equipos con acciones simultáneas como nitro, alas, el Coloso y El Devorador."
  },
  {
    videoId: "C8TMwyindSQ",
    title: "PuniRoadster",
    description: "Carrera 3D interactiva con física realista, turbo, saltos extremos y desafíos controlados en vivo por los regalos de TikTok Live."
  },
  {
    videoId: "myvtWRbDrDE",
    title: "PuniRide Motocross",
    description: "Motocross 2D con cuatro biomas, física extrema de saltos, nitro, cohete acumulativo, ave fénix y diez acciones interactivas controladas por tu directo."
  }
];

function initSteamCarousel() {
  const videoStage = document.getElementById("steamVideoStage");
  const titleEl = document.getElementById("steamGameTitle");
  const descEl = document.getElementById("steamGameDesc");
  const miniGrid = document.getElementById("steamMiniGrid");
  const dotsWrap = document.getElementById("steamDots");
  const prevBtn = document.getElementById("steamPrevBtn");
  const nextBtn = document.getElementById("steamNextBtn");
  const peekPrev = document.getElementById("steamPeekPrev");
  const peekNext = document.getElementById("steamPeekNext");
  const mainCard = document.getElementById("steamMainCard");

  if (!videoStage || !titleEl || !descEl || !miniGrid || !dotsWrap) return;

  const total = STEAM_GAMES_PLAYLIST.length;
  let currentIndex = 0;
  let isVideoPlaying = false;
  let autoTimer = null;
  let isHovered = false;

  const thumbUrl = (id) => `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`;

  function stopAuto() {
    if (autoTimer) {
      clearInterval(autoTimer);
      autoTimer = null;
    }
  }

  function startAuto() {
    stopAuto();
    if (isVideoPlaying || isHovered) return;
    autoTimer = setInterval(() => {
      if (!isVideoPlaying && !isHovered) {
        goTo(currentIndex + 1);
      }
    }, 7000);
  }

  function playCurrentVideoInline() {
    const game = STEAM_GAMES_PLAYLIST[currentIndex];
    isVideoPlaying = true;
    stopAuto();
    videoStage.innerHTML = `
      <iframe
        src="https://www.youtube.com/embed/${game.videoId}?autoplay=1&rel=0&modestbranding=1&playsinline=1"
        title="${game.title}"
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
        referrerpolicy="strict-origin-when-cross-origin"
        allowfullscreen
      ></iframe>
    `;
  }

  function renderSlide() {
    isVideoPlaying = false;
    const game = STEAM_GAMES_PLAYLIST[currentIndex];
    const prevIdx = (currentIndex - 1 + total) % total;
    const nextIdx = (currentIndex + 1) % total;

    // 1. Video Facade (reproduce inline al hacer clic, sin mandar a YouTube)
    videoStage.innerHTML = `
      <button type="button" class="steam-video-facade" id="steamPlayFacade" aria-label="Reproducir video de ${game.title}">
        <img src="${thumbUrl(game.videoId)}" alt="${game.title}" onerror="this.src='https://i.ytimg.com/vi/${game.videoId}/hqdefault.jpg'" />
        <div class="steam-video-vignette"></div>
        <span class="steam-play-btn" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="currentColor"><polygon points="6,4 20,12 6,20"></polygon></svg>
        </span>
        <span class="steam-play-caption">▶ Ver Gameplay en Vivo</span>
      </button>
    `;

    const playFacade = document.getElementById("steamPlayFacade");
    if (playFacade) {
      playFacade.addEventListener("click", playCurrentVideoInline);
    }

    // 2. Título y descripción corta (sin tags ni precios)
    titleEl.textContent = game.title;
    descEl.textContent = game.description;

    // 3. Peeks laterales
    if (peekPrev) {
      const prevGame = STEAM_GAMES_PLAYLIST[prevIdx];
      const img = peekPrev.querySelector("img");
      if (img) {
        img.src = thumbUrl(prevGame.videoId);
        img.alt = prevGame.title;
      }
      peekPrev.title = `Anterior: ${prevGame.title}`;
    }
    if (peekNext) {
      const nextGame = STEAM_GAMES_PLAYLIST[nextIdx];
      const img = peekNext.querySelector("img");
      if (img) {
        img.src = thumbUrl(nextGame.videoId);
        img.alt = nextGame.title;
      }
      peekNext.title = `Siguiente: ${nextGame.title}`;
    }

    // 5. Cuadrícula 2x2 derecha con los próximos 4 juegos
    const nextFour = [1, 2, 3, 4].map((offset) => (currentIndex + offset) % total);
    miniGrid.innerHTML = nextFour
      .map((idx) => {
        const g = STEAM_GAMES_PLAYLIST[idx];
        return `
          <button type="button" class="steam-mini-thumb" data-index="${idx}" title="${g.title}">
            <img src="${thumbUrl(g.videoId)}" alt="${g.title}" loading="lazy" onerror="this.src='https://i.ytimg.com/vi/${g.videoId}/hqdefault.jpg'" />
            <span class="steam-mini-thumb-title">${g.title}</span>
          </button>
        `;
      })
      .join("");

    miniGrid.querySelectorAll(".steam-mini-thumb").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = parseInt(btn.getAttribute("data-index"), 10);
        if (!isNaN(idx)) goTo(idx);
      });
    });

    // 6. Dots inferiores estilo Steam
    dotsWrap.innerHTML = STEAM_GAMES_PLAYLIST.map(
      (g, idx) => `
        <button
          type="button"
          class="steam-dot ${idx === currentIndex ? "active" : ""}"
          data-index="${idx}"
          role="tab"
          aria-selected="${idx === currentIndex}"
          aria-label="Ver ${g.title}"
          title="${g.title}"
        ></button>
      `
    ).join("");

    dotsWrap.querySelectorAll(".steam-dot").forEach((dot) => {
      dot.addEventListener("click", () => {
        const idx = parseInt(dot.getAttribute("data-index"), 10);
        if (!isNaN(idx)) goTo(idx);
      });
    });
  }

  function goTo(index) {
    currentIndex = ((index % total) + total) % total;
    renderSlide();
    startAuto();
  }

  if (prevBtn) prevBtn.addEventListener("click", () => goTo(currentIndex - 1));
  if (nextBtn) nextBtn.addEventListener("click", () => goTo(currentIndex + 1));
  if (peekPrev) peekPrev.addEventListener("click", () => goTo(currentIndex - 1));
  if (peekNext) peekNext.addEventListener("click", () => goTo(currentIndex + 1));

  // Pausar auto-avance al pasar el mouse por encima
  if (mainCard) {
    mainCard.addEventListener("mouseenter", () => {
      isHovered = true;
      stopAuto();
    });
    mainCard.addEventListener("mouseleave", () => {
      isHovered = false;
      startAuto();
    });

    // Soporte swipe táctil en móvil
    let touchStartX = 0;
    mainCard.addEventListener("touchstart", (e) => {
      touchStartX = e.changedTouches[0].screenX;
    }, { passive: true });
    mainCard.addEventListener("touchend", (e) => {
      const diff = e.changedTouches[0].screenX - touchStartX;
      if (Math.abs(diff) > 50) {
        goTo(diff < 0 ? currentIndex + 1 : currentIndex - 1);
      }
    }, { passive: true });
  }

  // Navegación con flechas del teclado si el usuario no está escribiendo
  document.addEventListener("keydown", (e) => {
    if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) return;
    if (e.key === "ArrowLeft") goTo(currentIndex - 1);
    if (e.key === "ArrowRight") goTo(currentIndex + 1);
  });

  renderSlide();
  startAuto();
}

