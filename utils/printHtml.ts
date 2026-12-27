export interface PrintHtmlOptions {
  windowFeatures?: string;
  delayMs?: number;
}

/**
 * طباعة مستند HTML (مثل تقرير إغلاق الوردية Z-Report وإيصالات الدرج) عبر إطار مخفي داخل الصفحة أولاً
 * لتفادي حظر النوافذ المنبثقة في المتصفح وتطبيق سطح المكتب Electron، مع إبقاء window.open كمسار بديل.
 */
export function printHtmlDocument(
  html: string,
  options: PrintHtmlOptions = {}
): boolean {
  const { windowFeatures = 'width=450,height=650', delayMs = 250 } = options;

  try {
    if (typeof document !== 'undefined' && document.body) {
      const iframe = document.createElement('iframe');
      iframe.setAttribute('aria-hidden', 'true');
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      iframe.style.opacity = '0';
      iframe.style.pointerEvents = 'none';
      document.body.appendChild(iframe);

      const frameWin = iframe.contentWindow;
      const frameDoc = iframe.contentDocument || frameWin?.document;

      if (frameWin && frameDoc) {
        frameDoc.open();
        frameDoc.write(html);
        frameDoc.close();

        let cleaned = false;
        const cleanup = () => {
          if (cleaned) return;
          cleaned = true;
          try {
            iframe.remove();
          } catch {
            if (iframe.parentNode) {
              iframe.parentNode.removeChild(iframe);
            }
          }
        };

        frameWin.addEventListener?.('afterprint', cleanup, { once: true });
        setTimeout(cleanup, 60000);

        setTimeout(() => {
          try {
            if (typeof frameWin.print !== 'function') {
              cleanup();
              return;
            }
            frameWin.focus?.();
            frameWin.print();
          } catch {
            cleanup();
          }
        }, delayMs);

        return true;
      }

      iframe.remove();
    }
  } catch {
    // الانتقال إلى مسار النافذة المنبثقة البديل عند تعذر الإطار المدمج
  }

  const printWindow = typeof window !== 'undefined'
    ? window.open('', '_blank', windowFeatures)
    : null;
  if (!printWindow) {
    return false;
  }

  printWindow.document.open();
  printWindow.document.write(html);
  printWindow.document.close();
  printWindow.focus();
  setTimeout(() => {
    printWindow.print();
  }, delayMs);
  return true;
}
