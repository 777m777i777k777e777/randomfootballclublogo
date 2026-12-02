import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Use Python's standard-library HTML and XML parsers without installing packages.
const validation = String.raw`
import json
import re
import struct
import sys
import xml.etree.ElementTree as ET
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import parse_qs, unquote, urljoin, urlsplit

HOME_URL = "https://randomfootballclublogo.com/"
SITEMAP_URL = HOME_URL + "sitemap.xml"
R2 = "https://pub-e180267a78614921b022128e601edd36.r2.dev"
FORMSPREE = "https://formspree.io"
FEEDBACK_URL = FORMSPREE + "/f/xojrevay"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_json(filename):
    def unique_object(pairs):
        result = {}
        for key, value in pairs:
            require(key not in result, f"{filename}: duplicate key {key!r}")
            result[key] = value
        return result

    def reject_constant(token):
        raise ValueError(f"{filename}: invalid JSON constant {token}")

    try:
        return json.loads(Path(filename).read_text(encoding="utf-8"),
                          object_pairs_hook=unique_object, parse_constant=reject_constant)
    except json.JSONDecodeError as error:
        raise ValueError(f"{filename}: {error}") from error


class SiteHTML(HTMLParser):
    def __init__(self):
        super().__init__()
        self.tags = {}
        self.title = ""
        self.in_title = False

    def handle_starttag(self, tag, attributes):
        self.tags.setdefault(tag, []).append(dict(attributes))
        if tag == "title":
            self.in_title = True

    def handle_endtag(self, tag):
        if tag == "title":
            self.in_title = False

    def handle_data(self, text):
        if self.in_title:
            self.title += text

    def select(self, tag, attribute, value):
        return [attrs for attrs in self.tags.get(tag, []) if attrs.get(attribute) == value]

    def one(self, tag, attribute, value):
        matches = self.select(tag, attribute, value)
        require(len(matches) == 1, f"index.html: expected one {tag} with {attribute}={value!r}")
        return matches[0]


def asset(url, source):
    require(isinstance(url, str) and url.strip(), f"{source}: missing asset URL")
    parsed = urlsplit(urljoin(HOME_URL, url))
    require(parsed.scheme == "https" and parsed.netloc == urlsplit(HOME_URL).netloc,
            f"{source}: expected a local asset, found {url!r}")
    root = Path.cwd()
    path = (root / unquote(parsed.path).lstrip("/")).resolve()
    require(path.is_relative_to(root) and path.is_file(), f"{source}: asset not found: {url}")
    return path, parse_qs(parsed.query)


def png_size(path):
    with path.open("rb") as image:
        header = image.read(24)
    require(len(header) == 24 and header[:16] == b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR",
            f"{path.name}: expected a PNG with an IHDR header")
    return struct.unpack(">II", header[16:])


def validate_catalog():
    filename = "logos_clean.json"
    catalog = read_json(filename)
    require(isinstance(catalog, dict), f"{filename}: expected an object keyed by club ID")
    require(len(catalog) == 20636, f"{filename}: expected 20,636 unique IDs, found {len(catalog):,}")
    for club_id, name in catalog.items():
        require(re.fullmatch(r"[0-9]+", club_id), f"{filename}: ID {club_id!r} must contain only digits")
        require(isinstance(name, str) and name.strip(), f"{filename}: empty or invalid name for ID {club_id}")
        require(name == name.strip(), f"{filename}: leading or trailing whitespace in name for ID {club_id}")
    print("logos_clean.json: 20,636 unique numeric IDs with nonempty, trimmed names")


def validate_html():
    site = SiteHTML()
    site.feed(Path("index.html").read_text(encoding="utf-8"))
    site.close()
    require(len(site.tags.get("title", [])) == 1 and site.title.strip(), "index.html: missing or empty title")
    description = site.one("meta", "name", "description").get("content")
    require(description and description.strip(), "index.html: missing or empty meta description")
    require(site.one("link", "rel", "canonical").get("href") == HOME_URL, "index.html: incorrect canonical")

    def og(property_name):
        return site.one("meta", "property", f"og:{property_name}").get("content", "")

    og_url = urlsplit(og("url"))
    require(og_url.scheme == "https" and og_url.netloc == urlsplit(HOME_URL).netloc,
            "index.html: og:url must use the main HTTPS domain")
    og_image, _ = asset(og("image"), "index.html og:image")
    width, height = og("image:width"), og("image:height")
    require(width.isascii() and width.isdecimal() and height.isascii() and height.isdecimal(),
            "index.html: og:image width and height must be integers")
    require(png_size(og_image) == (int(width), int(height)),
            f"{og_image.name}: PNG dimensions differ from og:image metadata")

    icons = [link for link in site.tags.get("link", []) if "icon" in (link.get("rel") or "").split()]
    require(icons, "index.html: missing favicon link")
    for link in icons:
        icon, _ = asset(link.get("href"), "index.html favicon")
        require(icon.name != "favicon.svg", "index.html: remove the legacy favicon.svg reference")
        declared = (link.get("sizes") or "").split()
        if link.get("rel") == "icon":
            require(declared, "index.html: favicon must declare sizes")
        if declared:
            w, h = png_size(icon)
            require(f"{w}x{h}" in declared, f"{icon.name}: PNG dimensions differ from the favicon sizes")
    asset(site.one("link", "rel", "apple-touch-icon").get("href"), "index.html apple-touch-icon")

    for tag, attribute, filename in [("link", "href", "style.css"), ("script", "src", "script.js")]:
        urls = [attrs[attribute] for attrs in site.tags.get(tag, [])
                if attrs.get(attribute) and (tag != "link" or attrs.get("rel") == "stylesheet")
                and Path(urlsplit(attrs[attribute]).path).name == filename]
        require(urls, f"index.html: missing {filename} reference")
        for url in urls:
            path, query = asset(url, f"index.html {filename}")
            require(path == Path(filename).resolve() and any(version.strip() for version in query.get("v", [])),
                    f"index.html: {filename} needs a nonempty v parameter")

    history = site.one("div", "id", "historyDots")
    require(history.get("role") == "group" and (history.get("aria-label") or "").strip(),
            "index.html: #historyDots needs role=group and a nonempty aria-label")
    require(site.one("form", "id", "feedbackForm").get("action") == FEEDBACK_URL,
            "index.html: #feedbackForm has the wrong Formspree endpoint")
    manifest, _ = asset(site.one("link", "rel", "manifest").get("href"), "index.html manifest")
    require(manifest == Path("site.webmanifest").resolve(), "index.html: expected site.webmanifest link")
    print("index.html: metadata, asset references, versions, history and feedback verified")


def validate_manifest():
    manifest = read_json("site.webmanifest")
    require(isinstance(manifest, dict), "site.webmanifest: expected a JSON object")
    icons = manifest.get("icons")
    require(isinstance(icons, list) and icons, "site.webmanifest: expected a nonempty icons array")
    for icon in icons:
        require(isinstance(icon, dict), "site.webmanifest: each icon must be an object")
        asset(icon.get("src"), "site.webmanifest icon")
    print("site.webmanifest: JSON and local icons verified")


def validate_indexing():
    robots = Path("robots.txt").read_text(encoding="utf-8")
    require(re.search(r"^Sitemap:[ \t]*" + re.escape(SITEMAP_URL) + r"[ \t]*$", robots, re.M | re.I),
            f"robots.txt: missing Sitemap: {SITEMAP_URL}")
    try:
        sitemap = ET.parse("sitemap.xml").getroot()
    except ET.ParseError as error:
        raise ValueError(f"sitemap.xml: {error}") from error
    ns = "{http://www.sitemaps.org/schemas/sitemap/0.9}"
    require(sitemap.tag == ns + "urlset", "sitemap.xml: expected a sitemap urlset")
    urls = sitemap.findall(f"{ns}url/{ns}loc")
    require(any((item.text or "").strip() == HOME_URL for item in urls),
            f"sitemap.xml: missing {HOME_URL}")
    print("robots.txt and sitemap.xml: primary domain verified")


def validate_headers():
    global_headers = {}
    global_rule = False
    for line in Path("_headers").read_text(encoding="utf-8").splitlines():
        if line.startswith("/"):
            global_rule = line.strip() == "/*"
        elif global_rule and ":" in line:
            name, value = line.split(":", 1)
            key = name.strip().lower()
            require(key not in global_headers, f"_headers: duplicate global header {key}")
            global_headers[key] = value.strip()
    for header in ["content-security-policy", "referrer-policy", "permissions-policy", "x-frame-options"]:
        require(global_headers.get(header), f"_headers: missing global {header}")
    require(global_headers.get("x-content-type-options", "").lower() == "nosniff",
            "_headers: global X-Content-Type-Options must be nosniff")

    directives = {}
    for directive in global_headers["content-security-policy"].split(";"):
        tokens = directive.split()
        if tokens:
            name, *sources = tokens
            require(name not in directives, f"_headers: duplicate CSP directive {name}")
            require(not any("*" in source for source in sources), f"_headers: CSP {name} has a wildcard source")
            directives[name] = sources
    for directive, origin in [("img-src", R2), ("connect-src", FORMSPREE), ("form-action", FORMSPREE)]:
        require(origin in directives.get(directive, []), f"_headers: CSP {directive} must allow {origin}")
    print("_headers: global security headers and CSP origins verified")


try:
    for file in ("index.html", "style.css", "script.js", "logos_clean.json",
                 "site.webmanifest", "sitemap.xml", "robots.txt", "_headers"):
        require(Path(file).is_file(), f"{file}: required site file is missing")
    validate_catalog()
    validate_html()
    validate_manifest()
    validate_indexing()
    validate_headers()
    print("Site validation passed")
except (ValueError, OSError) as error:
    print(f"Site validation failed: {error}", file=sys.stderr)
    sys.exit(1)
`;

const result = spawnSync('python3', ['-c', validation], {
  cwd: fileURLToPath(new URL('../', import.meta.url)),
  stdio: 'inherit',
});
if (result.error) console.error(`Cannot run site validation: ${result.error.message}`);
process.exitCode = result.status ?? 1;
