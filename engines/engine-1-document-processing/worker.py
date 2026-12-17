#!/usr/bin/env python3
"""E1: worker subprocess protocol (stdout JSON, stderr errors).

Usage: worker.py --validate FILE  (structural preflight before enqueue)
       worker.py --process FILE   (extract, normalize, return positional index)
Python worker runs in its own OS process; Engine 4 coordinates concurrent children.
"""
from __future__ import annotations

import collections
import json
import re
import shutil
import subprocess
import sys
import tempfile
import unicodedata
from pathlib import Path
from zipfile import BadZipFile, ZipFile

MAX_BYTES = 10 * 1024 * 1024
MAX_TOKENS = 200_000
MAX_PAGES = 500
TOKEN_PATTERN = re.compile(r"[^\W_]+", re.UNICODE)
SUPPORTED = {'.pdf', '.doc', '.docx', '.ppt', '.pptx'}
OLE_SIGNATURE = bytes.fromhex('D0CF11E0A1B11AE1')


def normalize_tokens(text: str) -> list[str]:
    return TOKEN_PATTERN.findall(unicodedata.normalize('NFKC', text).lower())


def verify_zip(path: Path, family: str) -> None:
    """Verify OPC parts and cap decompression size (zip bomb protection)."""
    with ZipFile(path) as archive:
        names = set(archive.namelist())
        if '[Content_Types].xml' not in names:
            raise ValueError('Office archive is missing content types')
        marker = 'word/document.xml' if family == '.docx' else 'ppt/presentation.xml'
        if marker not in names:
            raise ValueError('Not a valid ' + family + ' document')
        if len(names) > 2000 or sum(item.file_size for item in archive.infolist()) > 60 * 1024 * 1024:
            raise ValueError('Office archive expands beyond safe limits')
        if archive.testzip() is not None:
            raise ValueError('Office archive has a damaged member')


def verify_document(path: Path) -> str:
    suffix = path.suffix.lower()
    if suffix not in SUPPORTED:
        raise ValueError('Unsupported file format; use PDF, DOC/DOCX or PPT/PPTX')
    if not path.is_file() or path.stat().st_size <= 0 or path.stat().st_size > MAX_BYTES:
        raise ValueError('File must be 1 byte to 10 MB')
    with path.open('rb') as stream:
        signature = stream.read(8)
    if suffix == '.pdf':
        if not signature.startswith(b'%PDF-'):
            raise ValueError('Invalid PDF signature')
        from pypdf import PdfReader
        reader = PdfReader(str(path), strict=True)
        if reader.is_encrypted:
            raise ValueError('Encrypted PDFs are unsupported')
        if not 1 <= len(reader.pages) <= MAX_PAGES:
            raise ValueError('PDF page limit is 1–500 pages')
        for page in reader.pages:
            # Accessing every page verifies page-tree structure without doing full text extraction.
            if page is None:
                raise ValueError('Unreadable PDF page')
    elif suffix in ('.docx', '.pptx'):
        if not signature.startswith(b'PK'):
            raise ValueError('Invalid Office archive signature')
        verify_zip(path, suffix)
        if suffix == '.docx':
            from docx import Document
            Document(str(path))
        else:
            from pptx import Presentation
            Presentation(str(path))
    else:
        if signature != OLE_SIGNATURE:
            raise ValueError('Legacy Office file must have an OLE document signature')
        if not shutil.which('soffice'):
            raise ValueError('LibreOffice (soffice) is needed for legacy .doc and .ppt files')
        # Validate actual convertibility before accepting and queuing the file.
        with tempfile.TemporaryDirectory(prefix='unidoc-validate-') as directory:
            convert_legacy(path, Path(directory))
    return suffix


def convert_legacy(path: Path, directory: Path) -> Path:
    if not shutil.which('soffice'):
        raise ValueError('LibreOffice (soffice) is needed for legacy Office formats')
    suffix = '.docx' if path.suffix.lower() == '.doc' else '.pptx'
    target_format = 'docx' if suffix == '.docx' else 'pptx'
    try:
        result = subprocess.run(
            ['soffice', '-env:UserInstallation=file://' + str(directory / 'lo-profile'),
             '--headless', '--convert-to', target_format, '--outdir', str(directory), str(path)],
            capture_output=True, text=True, timeout=35, check=False,
        )
    except subprocess.TimeoutExpired as e:
        raise ValueError('Legacy document conversion timed out') from e
    converted = directory / (path.stem + suffix)
    if result.returncode != 0 or not converted.exists():
        raise ValueError('Legacy document cannot be converted safely')
    verify_zip(converted, suffix)
    return converted


def extract_text(path: Path) -> str:
    suffix = path.suffix.lower()
    if suffix == '.pdf':
        from pypdf import PdfReader
        reader = PdfReader(str(path), strict=True)
        return '\n'.join(page.extract_text() or '' for page in reader.pages)
    if suffix == '.docx':
        from docx import Document
        doc = Document(str(path))
        parts = [p.text for p in doc.paragraphs]
        for table in doc.tables:
            for row in table.rows:
                parts.extend(cell.text for cell in row.cells)
        return '\n'.join(parts)
    if suffix == '.pptx':
        from pptx import Presentation
        deck = Presentation(str(path))
        parts = []
        for slide in deck.slides:
            for shape in slide.shapes:
                if shape.has_text_frame:
                    parts.append(shape.text)
                if shape.has_table:
                    for row in shape.table.rows:
                        parts.extend(cell.text for cell in row.cells)
        return '\n'.join(parts)
    if suffix in ('.doc', '.ppt'):
        with tempfile.TemporaryDirectory(prefix='unidoc-convert-') as directory:
            return extract_text(convert_legacy(path, Path(directory)))
    raise ValueError('Unsupported extension')


def process(path: Path) -> dict:
    verify_document(path)
    text = extract_text(path)
    tokens = normalize_tokens(text)
    if not tokens:
        raise ValueError('No extractable text found (scanned files require OCR)')
    if any(len(token.encode('utf-8')) > 512 for token in tokens):
        raise ValueError('A token exceeds the safe index key length')
    if len(tokens) > MAX_TOKENS:
        raise ValueError(f'Document exceeds {MAX_TOKENS:,} tokens')
    positions = collections.defaultdict(list)
    for index, token in enumerate(tokens):
        positions[token].append(index)
    # Snippets come from this bounded excerpt, never from file system paths.
    return {'document_length': len(tokens), 'terms': positions, 'extracted_text': text[:250_000]}


def main() -> int:
    if len(sys.argv) != 3 or sys.argv[1] not in ('--validate', '--process'):
        print('Usage: worker.py (--validate | --process) FILE', file=sys.stderr)
        return 2
    try:
        path = Path(sys.argv[2]).resolve(strict=True)
        output = {'valid': True, 'extension': verify_document(path)} if sys.argv[1] == '--validate' else process(path)
        print(json.dumps(output, ensure_ascii=False, separators=(',', ':')))
        return 0
    except (BadZipFile, ValueError, OSError) as error:
        print(f'{type(error).__name__}: {error}', file=sys.stderr)
        return 1
    except Exception as error:
        print(f'Unable to process document: {type(error).__name__}: {error}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
