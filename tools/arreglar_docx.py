"""Post-proceso del informe exportado desde el doc a Word:
- las fórmulas vienen como código LaTeX crudo → se reemplazan por la fórmula legible (Cambria Math, centrada);
- la firma viene en inglés («Nov 27, 2026 · @Nn») → fecha en castellano y autor.

Uso: python tools/arreglar_docx.py Informe_metodologia_IDC.docx
"""
import re
import shutil
import sys
import zipfile
from xml.sax.saxutils import escape

# En el orden en que aparecen en el informe (sección 4).
FORMULAS = [
    "IDC = (w₁·C₁ + w₂·C₂ + w₃·C₃ + w₄·C₄) / (w₁ + w₂ + w₃ + w₄) × (1 − w₅·C₅)",
    "q = f_escala · f_año · f_GDB        f_escala = mín(1; (E / e)^0,7)",
    "C₁ = 1 − Π (1 − coberturaᵢ · qᵢ)",
    "C₂ = k_ext · ( 0,6 · [1 − Π (1 − cᵢ · qᵢ · e^(−dᵢ / 2a))] + 0,4 · D_anillo )",
    "C₃ = 1 − e^(−Σ qᵢ / x₀)        x₀ = 4 · √(área / 2.860 km²)",
    "v_t = 1 − e^(−f_t / f₀,t)        C₄ = mín(1; 0,45·v_dat + 0,25·v_est + 0,20·v_fós + 0,10·v_yac + b_geof)",
    "C₅ = mín(1; n_conflictos / 10)",
]
AUTOR = "Carlos Venegas"
FECHA = "27 de noviembre de 2026"


def parrafo_formula(texto):
    return ('<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="120" w:after="120"/></w:pPr>'
            '<w:r><w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/><w:i/><w:sz w:val="22"/></w:rPr>'
            f'<w:t xml:space="preserve">{escape(texto)}</w:t></w:r></w:p>')


def main(ruta):
    tmp = ruta + ".tmp"
    with zipfile.ZipFile(ruta) as z:
        partes = {n: z.read(n) for n in z.namelist()}
    x = partes["word/document.xml"].decode("utf-8")
    parrafos = re.findall(r"<w:p>.*?</w:p>", x, re.S)
    latex = [p for p in parrafos
             if re.search(r"\\(mathrm|prod|min|frac|qquad|sqrt|mathrm)|_\{|\^\{", "".join(re.findall(r"<w:t[^>]*>(.*?)</w:t>", p)))]
    if len(latex) != len(FORMULAS):
        sys.exit(f"Se esperaban {len(FORMULAS)} fórmulas y hay {len(latex)} párrafos LaTeX: revisar antes de reemplazar.")
    for p, f in zip(latex, FORMULAS):
        x = x.replace(p, parrafo_formula(f), 1)
    x = x.replace(">Nov 27, 2026<", f">{FECHA}<", 1).replace(">@Nn<", f">{AUTOR}<", 1)
    partes["word/document.xml"] = x.encode("utf-8")
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
        for n, b in partes.items():
            z.writestr(n, b)
    shutil.move(tmp, ruta)
    print(f"{len(latex)} fórmulas reemplazadas; firma: {FECHA} · {AUTOR}")


if __name__ == "__main__":
    main(sys.argv[1])
