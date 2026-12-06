/* SaveVid — عرض صورة الفيديو في بطاقة النتيجة */
(() => {
  "use strict";

  const YT_ID = /(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/|\/live\/)([\w-]{11})/i;

  function ytThumb(link) {
    const m = YT_ID.exec(String(link || ""));
    return m ? `https://i.ytimg.com/vi/${m[1]}/hqdefault.jpg` : null;
  }

  function clearThumb() {
    const box = document.getElementById("thumb");
    if (!box) return;
    box.querySelector(".thumb-img")?.remove();
    box.classList.remove("has-img");
  }

  function setThumb(sources) {
    const list = sources.filter(Boolean);
    const box = document.getElementById("thumb");
    if (!box || !list.length) return;

    let img = box.querySelector(".thumb-img");
    if (!img) {
      img = document.createElement("img");
      img.className = "thumb-img";
      img.alt = "";
      img.decoding = "async";
      img.referrerPolicy = "no-referrer";
      box.insertBefore(img, box.firstChild);
    }

    let i = 0;
    img.onerror = () => {
      i += 1;
      if (i < list.length) img.src = list[i];
      else clearThumb();
    };
    img.onload = () => box.classList.add("has-img");
    img.src = list[0];
  }

  document.getElementById("downloadForm")?.addEventListener("submit", () => {
    clearThumb();
    const link = document.getElementById("videoUrl")?.value || "";
    const yt = ytThumb(link);
    if (yt) setThumb([yt]);
  });

  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const res = await nativeFetch(...args);
    try {
      const reqUrl = typeof args[0] === "string" ? args[0] : args[0]?.url || "";
      if (reqUrl.includes("/api/resolve")) {
        const origin = new URL(reqUrl, location.href).origin;
        const link = new URL(reqUrl, location.href).searchParams.get("url") || "";
        res.clone().json().then((data) => {
          if (!data || !data.ok) { if (!ytThumb(link)) clearThumb(); return; }
          const thumb = data.thumbnail;
          setThumb([
            thumb ? `${origin}/api/thumb?u=${encodeURIComponent(thumb)}` : null,
            thumb,
            ytThumb(link),
          ]);
        }).catch(() => {});
      }
    } catch { /* لا نعطّل الطلب الأصلي */ }
    return res;
  };
})();
