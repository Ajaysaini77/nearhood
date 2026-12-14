"""Local Hindi and English speech transcription for vendor inventory."""

import os
import re
import tempfile
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.routes.auth import current_user
from database import get_db
from models import Category, User


router = APIRouter(prefix="/api/catalog/inventory", tags=["catalog"])
MAX_AUDIO_BYTES = 25 * 1024 * 1024
_whisper_model = None

_FIELD_LABELS = (
    r"product\s+(?:ka\s+)?(?:name|naam|nama)",
    r"item\s+(?:ka\s+)?(?:name|naam|nama)",
    r"prodakta\s+(?:ka\s+)?(?:name|naam|nama)",
    r"itema\s+(?:ka\s+)?(?:name|naam|nama)",
    r"brand",
    r"pack\s*size",
    r"peka\s+saija",
    r"paika\s+saija",
    r"unit",
    r"maatra|matra|mAtra|mAtra",
    r"maximum\s+retail\s+price",
    r"mrp",
    r"emaarapi",
    r"bikri\s+(?:mulya|mUlya)",
    r"keemat|kimat|daam|dAma|xama",
    r"selling\s+price",
    r"selimga\s+praisa",
    r"sell(?:ing)?\s+for",
    r"price",
    r"vikray\s+(?:mulya|mUlya)",
    r"bechne\s+ka\s+(?:daam|dAma)",
    r"stock",
    r"staoka",
    r"quantity",
    r"available",
    r"category",
    r"kaitegari|ketegari",
    r"varg|shreni|sreni",
)

_CATEGORY_ALIASES = {
    "vegetables and fruits": (
        "vegetable", "fruit", "produce", "sabji", "sabzi", "phal",
        "potato", "potatoes", "aloo", "alu", "onion", "onions", "pyaz", "pyaja",
        "tomato", "tomatoes", "tamatar",
    ),
    "dairy bread and eggs": ("dairy", "milk", "doodh", "dudh", "bread", "egg", "anda"),
    "snacks and beverages": ("snack", "beverage", "drink", "chai", "juice"),
    "atta rice and dal": ("atta", "rice", "chawal", "chaval", "dal", "daal", "grain"),
    "electronics and accessories": ("electronics", "charger", "cable", "accessory"),
    "home and cleaning": ("home", "cleaning", "safai", "detergent", "household"),
}

_HINDI_NUMBER_WORDS = {
    "शून्य": 0, "जीरो": 0,
    "एक": 1, "दो": 2, "तीन": 3, "चार": 4,
    "पांच": 5, "पाँच": 5, "छह": 6, "छः": 6, "सात": 7, "आठ": 8, "नौ": 9,
    "दस": 10, "ग्यारह": 11, "बारह": 12, "तेरह": 13, "चौदह": 14,
    "पंद्रह": 15, "पन्द्रह": 15, "सोलह": 16, "सत्रह": 17, "अठारह": 18,
    "उन्नीस": 19, "बीस": 20, "इक्कीस": 21, "बाईस": 22, "तेईस": 23,
    "चौबीस": 24, "पच्चीस": 25, "छब्बीस": 26, "सत्ताईस": 27,
    "अट्ठाईस": 28, "उनतीस": 29, "तीस": 30, "चालीस": 40,
    "पचास": 50, "साठ": 60, "सत्तर": 70, "अस्सी": 80, "नब्बे": 90,
    "सौ": 100, "हजार": 1000, "हज़ार": 1000,
}

_NUMBER_WORDS = {
    "zero": 0, "shunya": 0, "shoonya": 0,
    "one": 1, "ek": 1, "eka": 1,
    "two": 2, "do": 2,
    "three": 3, "teen": 3, "tina": 3,
    "four": 4, "char": 4, "chaar": 4, "chara": 4,
    "five": 5, "panch": 5, "paanch": 5, "pancha": 5,
    "six": 6, "chhe": 6, "chheh": 6, "che": 6,
    "seven": 7, "saat": 7, "sat": 7, "sata": 7,
    "eight": 8, "aath": 8, "ath": 8, "ata": 8, "atha": 8, "aatha": 8,
    "nine": 9, "nau": 9, "nava": 9,
    "ten": 10, "das": 10, "dasha": 10,
    "eleven": 11, "gyarah": 11, "gyara": 11,
    "twelve": 12, "barah": 12, "bara": 12,
    "thirteen": 13, "terah": 13,
    "fourteen": 14, "chaudah": 14,
    "fifteen": 15, "pandrah": 15,
    "sixteen": 16, "solah": 16,
    "seventeen": 17, "satrah": 17,
    "eighteen": 18, "atharah": 18,
    "nineteen": 19, "unnis": 19,
    "twenty": 20, "bees": 20,
    "thirty": 30, "tees": 30,
    "forty": 40, "chalis": 40, "chaalis": 40,
    "fifty": 50, "pachas": 50, "pachasa": 50, "pacasa": 50, "pachaas": 50, "pachaasa": 50,
    "sixty": 60, "saath": 60, "satha": 60,
    "seventy": 70, "sattar": 70, "sattara": 70,
    "eighty": 80, "assi": 80, "asi": 80,
    "ninety": 90, "nabbe": 90,
    "hundred": 100, "sau": 100,
    "thousand": 1000, "hazaar": 1000, "hazar": 1000,
    "xasa": 10, "pamxraha": 15, "pamca": 5,
}


def _replace_hindi_number_words(text: str) -> str:
    for word, value in sorted(_HINDI_NUMBER_WORDS.items(), key=lambda item: len(item[0]), reverse=True):
        text = re.sub(
            rf"(?<![\u0900-\u097f]){re.escape(word)}(?![\u0900-\u097f])",
            str(value),
            text,
        )
    return text


_NUMBER_WORD_PATTERN = "|".join(
    re.escape(word) for word in sorted(_NUMBER_WORDS, key=len, reverse=True)
)
_MEASURE_MENTION = re.compile(
    rf"(?P<amount>\d[\d,]*(?:\.\d+)?|(?:{_NUMBER_WORD_PATTERN})(?:\s+(?:{_NUMBER_WORD_PATTERN}))?)\s*"
    r"(?P<unit>kilograms?|kgs?|kilos?|kg|grams?|g|litres?|liters?|l|"
    r"millilit(?:er|re)s?|ml|pieces?|pcs?|units?|dozens?|doz|k)\b",
    flags=re.IGNORECASE,
)


def _transcribe_local_with_language(path: str) -> tuple[str, str]:
    global _whisper_model
    try:
        from faster_whisper import WhisperModel
    except ImportError as exc:
        raise HTTPException(
            status_code=503,
            detail="Local Whisper is not installed. Install backend requirements and try again.",
        ) from exc

    if _whisper_model is None:
        model_name = os.getenv("WHISPER_MODEL", "small")
        try:
            _whisper_model = WhisperModel(model_name, device="cpu", compute_type="int8")
        except (OSError, RuntimeError) as exc:
            raise HTTPException(
                status_code=503,
                detail=f"Could not load local Whisper model '{model_name}'. Check model download access and disk space.",
            ) from exc

    segments, info = _whisper_model.transcribe(
        path,
        beam_size=3,
        vad_filter=True,
        language=None,
        task="transcribe",
        condition_on_previous_text=False,
    )
    transcript = " ".join(
        segment.text.strip() for segment in segments if segment.text.strip()
    ).strip()
    return transcript, info.language


def _transcribe_local(path: str) -> str:
    return _transcribe_local_with_language(path)[0]


def _transliterate_hindi(transcript: str) -> str:
    try:
        from indic_transliteration import sanscript
        from indic_transliteration.sanscript import transliterate
    except ImportError as exc:
        raise HTTPException(
            status_code=503,
            detail="Hindi script conversion is unavailable. Install backend requirements and try again.",
        ) from exc
    transcript = _replace_hindi_number_words(transcript)
    romanized = transliterate(transcript, sanscript.DEVANAGARI, sanscript.WX)
    return romanized.replace("\u0949", "o").casefold()


def _normalize_tokens(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", text.casefold().replace("&", " and ")).strip()


def _capture_field(text: str, labels: tuple[str, ...]) -> Optional[str]:
    all_labels = "|".join(f"(?:{label})" for label in sorted(_FIELD_LABELS, key=len, reverse=True))
    selected_labels = "|".join(f"(?:{label})" for label in sorted(labels, key=len, reverse=True))
    match = re.search(
        rf"\b(?:{selected_labels})\b\s*(?:(?:is|hai|of|:)\s*)?"
        rf"(.+?)(?=\s*(?:[,;.]|$)|\s+\b(?:{all_labels})\b)",
        text,
        flags=re.IGNORECASE,
    )
    return match.group(1).strip() if match else None


def _parse_number_value(value: Optional[str]) -> Optional[float]:
    if not value:
        return None
    numeric = re.search(r"\d[\d,]*(?:\.\d+)?", value)
    if numeric:
        return float(numeric.group(0).replace(",", ""))

    tokens = [
        token for token in re.findall(r"[a-z]+", value.casefold())
        if token not in {"rs", "rupee", "rupees", "rupaya", "rupaye", "item", "items", "piece", "pieces"}
    ]
    if not tokens or any(token not in _NUMBER_WORDS for token in tokens):
        return None
    total = 0
    current = 0
    for token in tokens:
        number = _NUMBER_WORDS[token]
        if number == 100:
            current = max(current, 1) * number
        elif number >= 1000:
            total += max(current, 1) * number
            current = 0
        else:
            current += number
    return float(total + current)


def _find_category(transcript: str, categories: list[Category]) -> Optional[Category]:
    normalized_transcript = f" {_normalize_tokens(transcript)} "
    for category in categories:
        normalized_name = _normalize_tokens(category.name)
        if normalized_name and f" {normalized_name} " in normalized_transcript:
            return category
        aliases = _CATEGORY_ALIASES.get(normalized_name, ())
        if any(f" {_normalize_tokens(alias)} " in normalized_transcript for alias in aliases):
            return category
    return None


def extract_inventory_draft(transcript: str, categories: list[Category]) -> dict:
    name = _capture_field(
        transcript,
        (
            r"product\s+(?:ka\s+)?(?:name|naam|nama)",
            r"item\s+(?:ka\s+)?(?:name|naam|nama)",
            r"prodakta\s+(?:ka\s+)?(?:name|naam|nama)",
            r"itema\s+(?:ka\s+)?(?:name|naam|nama)",
            r"(?:naam|nama)",
        ),
    )
    if not name:
        add_match = re.search(
            r"\b(?:add|list|sell|jodo|jod|dalo|daalo)\s+(.+?)(?=\s+\b(?:brand|pack\s*size|peka\s+saija|paika\s+saija|unit|mrp|emaarapi|selling\s+price|selimga\s+praisa|price|stock|staoka|quantity|category|kaitegari|ketegari)\b|[,;.]|$)",
            transcript,
            flags=re.IGNORECASE,
        )
        name = add_match.group(1).strip() if add_match else ""

    brand = _capture_field(transcript, (r"brand",))
    unit = _capture_field(
        transcript,
        (r"pack\s*size", r"peka\s+saija", r"paika\s+saija", r"unit", r"maatra", r"matra"),
    )
    if unit:
        unit_number = re.match(
            r"^(one|ek|eka|two|do|three|teen|tina|four|char|chaar|chara|five|panch|paanch|pancha|\d+)\s+(.+)$",
            unit,
            flags=re.IGNORECASE,
        )
        if unit_number:
            parsed_unit_number = _parse_number_value(unit_number.group(1))
            if parsed_unit_number is not None:
                unit = f"{int(parsed_unit_number)} {unit_number.group(2)}"
    mrp = _parse_number_value(_capture_field(
        transcript,
        (r"maximum\s+retail\s+price", r"mrp", r"emaarapi"),
    ))
    selling_price = _parse_number_value(_capture_field(
        transcript,
        (
            r"selling\s+price",
            r"selimga\s+praisa",
            r"sell(?:ing)?\s+for",
            r"price",
            r"vikray\s+(?:mulya|mUlya)",
            r"bechne\s+ka\s+(?:daam|dAma)",
            r"bikri\s+(?:mulya|mUlya)",
            r"keemat|kimat|daam|dAma",
        ),
    ))
    quantity = _parse_number_value(_capture_field(
        transcript,
        (r"stock", r"staoka", r"quantity", r"available"),
    ))
    category = _find_category(transcript, categories)
    if category is None and name:
        category = _find_category(name, categories)

    return {
        "name": name[:140] if name else "",
        "brand": brand[:80] if brand else "",
        "unit": unit[:40] if unit else "",
        "mrp": mrp,
        "selling_price": selling_price,
        "quantity": int(quantity) if quantity is not None else None,
        "category_id": category.id if category else None,
    }


def _natural_item_name(text: str) -> str:
    name = re.split(
        r"\b(?:which|that|mrp|emaarapi|selling\s+price|price|costs?|stock|quantity|"
        r"category|brand|pack\s*size|unit|vikray\s+(?:mulya|mUlya)|"
        r"bechne\s+ka\s+(?:daam|dAma)|bikri\s+(?:mulya|mUlya)|keemat|kimat|daam|dAma|xama|"
        r"\d+(?:\.\d+)?\s*(?:%|percent|pratishat|pratisat|prawisawa)?\s*"
        r"(?:less|lower|cheaper|kam|kama))\b",
        text,
        maxsplit=1,
        flags=re.IGNORECASE,
    )[0]
    name = re.sub(r"^\s*(?:(?:is|are|of|the)\s+)+", "", name, flags=re.IGNORECASE)
    name = re.sub(r"^\s*(?:i have|we have|there are)\s+", "", name, flags=re.IGNORECASE)
    name = re.sub(r"\s+(?:hai|he|hain)\s*$", "", name, flags=re.IGNORECASE)
    return re.sub(r"\s+", " ", name).strip(" \t\r\n,.;:-").strip()[:140]


def _normalized_measure(unit: str) -> str:
    normalized = unit.casefold()
    if normalized in {"k", "kg", "kgs", "kilo", "kilos", "kilogram", "kilograms"}:
        return "kg"
    if normalized in {"g", "gram", "grams"}:
        return "g"
    if normalized in {"l", "litre", "litres", "liter", "liters"}:
        return "l"
    if normalized in {"ml", "milliliter", "milliliters", "millilitre", "millilitres"}:
        return "ml"
    if normalized in {"pcs", "piece", "pieces", "unit", "units"}:
        return "piece"
    if normalized in {"doz", "dozen", "dozens"}:
        return "dozen"
    return normalized


def extract_inventory_drafts(transcript: str, categories: list[Category]) -> list[dict]:
    """Extract measurable product entries without inventing their prices."""
    mentions = list(_MEASURE_MENTION.finditer(transcript))
    if not mentions:
        draft = extract_inventory_draft(transcript, categories)
        if draft["name"] and draft["category_id"] is None:
            category = _find_category(draft["name"], categories)
            if category:
                draft["category_id"] = category.id
        return [draft]

    drafts = []
    variant_details = []
    for index, mention in enumerate(mentions):
        end = mentions[index + 1].start() if index + 1 < len(mentions) else len(transcript)
        segment = transcript[mention.start():end].strip(" \t\r\n,;.")
        tail = segment[mention.end() - mention.start():]
        tail = re.split(
            r"\b(?:but|lekina|and then|then|also)\b",
            tail,
            maxsplit=1,
            flags=re.IGNORECASE,
        )[0]
        name = _natural_item_name(tail)
        if not name:
            continue

        draft = extract_inventory_draft(segment, categories)
        parsed_amount = _parse_number_value(mention.group("amount"))
        if parsed_amount is None:
            continue
        amount = parsed_amount
        measure = _normalized_measure(mention.group("unit"))
        whole_amount = int(amount) == amount
        draft.update({
            "name": name,
            "unit": draft["unit"] or (f"1 {measure}" if whole_amount else f"{amount:g} {measure}")[:40],
            "quantity": draft["quantity"] if draft["quantity"] is not None
            else (int(amount) if whole_amount else 1),
        })
        if draft["category_id"] is None:
            category = _find_category(name, categories)
            if category:
                draft["category_id"] = category.id
        discount = re.search(
            r"(?P<percent>\d+(?:\.\d+)?)\s*"
            r"(?:%|percent|pratishat|pratisat|prawisawa)?\s*"
            r"(?:less|lower|cheaper|kam|kama)\b",
            segment,
            flags=re.IGNORECASE,
        )
        drafts.append(draft)
        prior_context = transcript[max(0, mention.start() - 24):mention.start()]
        variant_details.append({
            "discount": float(discount.group("percent")) if discount else None,
            "is_subtype": bool(
                re.match(r"\s*(?:is|are)\b", tail, flags=re.IGNORECASE)
                or re.search(r"\b(?:but|lekina|whereas|instead)\b", prior_context, flags=re.IGNORECASE)
            ),
        })

    for index, draft in enumerate(drafts):
        details = variant_details[index]
        if not details["is_subtype"]:
            continue
        variant_name = _normalize_tokens(draft["name"])
        parent_index = next(
            (
                previous for previous in range(index - 1, -1, -1)
                if _normalize_tokens(drafts[previous]["name"])
                and re.search(
                    rf"\b{re.escape(_normalize_tokens(drafts[previous]['name']))}\b",
                    variant_name,
                )
            ),
            None,
        )
        if parent_index is None:
            continue
        parent = drafts[parent_index]
        if isinstance(parent["quantity"], int) and isinstance(draft["quantity"], int):
            parent["quantity"] = max(0, parent["quantity"] - draft["quantity"])
        if details["discount"] is not None and parent["selling_price"] is not None:
            draft["selling_price"] = round(
                parent["selling_price"] * (1 - details["discount"] / 100),
                2,
            )

    return drafts or [extract_inventory_draft(transcript, categories)]


class TextInventoryRequest(BaseModel):
    text: str = Field(min_length=1, max_length=3000)


@router.post("/voice-draft")
async def transcribe_inventory_voice(
    audio: UploadFile = File(...),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    if user.role != "vendor":
        raise HTTPException(status_code=403, detail="Only vendor accounts can create inventory items.")
    if not audio.content_type or not audio.content_type.startswith("audio/"):
        raise HTTPException(status_code=415, detail="Upload an audio recording to create an inventory item.")

    content = await audio.read(MAX_AUDIO_BYTES + 1)
    if not content:
        raise HTTPException(status_code=400, detail="The audio recording is empty.")
    if len(content) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="Audio recordings must be 25 MB or smaller.")

    suffix = Path(audio.filename or "").suffix[:10] or ".webm"
    temp_path = None
    try:
        with tempfile.NamedTemporaryFile(prefix="nearhood-voice-", suffix=suffix, delete=False) as temp_audio:
            temp_audio.write(content)
            temp_path = temp_audio.name
        transcript, language = await run_in_threadpool(_transcribe_local_with_language, temp_path)
    finally:
        if temp_path and os.path.exists(temp_path):
            os.unlink(temp_path)
        await audio.close()

    if not transcript:
        raise HTTPException(status_code=422, detail="Whisper could not detect speech. Try a clearer recording.")
    if language not in {"en", "hi"}:
        raise HTTPException(status_code=422, detail="Speak in Hindi or English for voice inventory entry.")
    if language == "hi":
        transcript = await run_in_threadpool(_transliterate_hindi, transcript)

    categories = db.query(Category).order_by(Category.display_order.asc(), Category.name.asc()).all()
    drafts = extract_inventory_drafts(transcript, categories)
    return {
        "transcript": transcript,
        "language": language,
        "draft": drafts[0],
        "drafts": drafts,
        "engine": "faster-whisper-local",
    }


@router.post("/text-draft")
def parse_inventory_text(
    payload: TextInventoryRequest,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    if user.role != "vendor":
        raise HTTPException(status_code=403, detail="Only vendor accounts can create inventory items.")
    categories = db.query(Category).order_by(Category.display_order.asc(), Category.name.asc()).all()
    text = payload.text.strip()
    if not text:
        raise HTTPException(status_code=422, detail="Describe at least one inventory item.")
    parsed_text = _transliterate_hindi(text) if re.search(r"[\u0900-\u097f]", text) else text
    return {
        "transcript": text,
        "language": "text",
        "drafts": extract_inventory_drafts(parsed_text, categories),
        "engine": "local-inventory-parser",
    }
