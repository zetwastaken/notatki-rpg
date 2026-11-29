import base64
import io
import json
import logging
import pathlib
import subprocess
import sys
import tempfile

from PIL import Image, ImageOps
from weasyprint import HTML
from weasyprint.urls import URLFetchingError


def normalize_image(resource):
    data = base64.b64decode(resource["data"], validate=True)
    if resource["type"] == "image/avif":
        with tempfile.TemporaryDirectory() as folder:
            source = pathlib.Path(folder) / "image.avif"
            target = source.with_suffix(".png")
            source.write_bytes(data)
            subprocess.run(
                ["avifdec", "-j", "1", str(source), str(target)],
                capture_output=True, timeout=15, check=True,
            )
            data = target.read_bytes()
    with Image.open(io.BytesIO(data)) as original:
        image = ImageOps.exif_transpose(original)
        image.thumbnail((2400, 2400), Image.Resampling.LANCZOS)
        result = io.BytesIO()
        alpha = "A" in image.getbands() or "transparency" in image.info
        if original.format == "JPEG":
            image.convert("RGB").save(result, format="JPEG", quality=88, optimize=True)
            return {"string": result.getvalue(), "mime_type": "image/jpeg"}
        image.convert("RGBA" if alpha else "RGB").save(result, format="PNG")
        return {"string": result.getvalue(), "mime_type": "image/png"}


payload = json.load(sys.stdin)
resources = {
    "atlas-image:" + key: normalize_image(resource)
    for key, resource in payload["resources"].items()
}


def fetch(url):
    if url not in resources:
        raise URLFetchingError("Resource is outside the export snapshot")
    return resources[url].copy()


class RenderErrors(logging.Handler):
    failed = False

    def emit(self, record):
        self.failed = True
        print(record.getMessage(), file=sys.stderr)


errors = RenderErrors(logging.ERROR)
logging.getLogger("weasyprint").addHandler(errors)
document = HTML(string=payload["html"], url_fetcher=fetch).render()
anchors = {key for page in document.pages for key in page.anchors}
if any(kind == "internal" and target not in anchors for page in document.pages for kind, target, *_ in page.links):
    raise RuntimeError("PDF contains an internal link without a destination")
pdf = document.write_pdf()
if errors.failed:
    raise RuntimeError("Not all PDF resources could be rendered")
sys.stdout.buffer.write(pdf)
