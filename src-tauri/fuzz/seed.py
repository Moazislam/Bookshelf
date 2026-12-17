"""Start each parser inside the archive rather than at an empty ZIP header."""
from base64 import b64decode
from pathlib import Path
from zipfile import ZipFile

archives = {
    "epub": {
        "META-INF/container.xml": '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
        "book.opf": '<package><metadata><title>Sample &amp; test</title></metadata><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>',
        "a.xhtml": "<html><body><p>Sample</p></body></html>",
    },
    "docx": {
        "word/document.xml": "<w:document><w:body><w:p><w:r><w:t>Sample &unknown;</w:t></w:r></w:p></w:body></w:document>",
    },
    "pptx": {
        "ppt/presentation.xml": '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>',
        "ppt/_rels/presentation.xml.rels": '<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/></Relationships>',
        "ppt/slides/slide1.xml": "<p:sld><a:p><a:r><a:t>Sample</a:t></a:r></a:p></p:sld>",
    },
    "cbz": {
        "ComicInfo.xml": "<ComicInfo><Title>Sample</Title></ComicInfo>",
        "page1.png": b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="),
    },
}
for kind, entries in archives.items():
    dest = Path(__file__).parent / "corpus" / kind / "sample.zip"
    dest.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(dest, "w") as archive:
        for name, data in entries.items():
            archive.writestr(name, data)
    with ZipFile(dest) as archive:
        assert archive.testzip() is None
