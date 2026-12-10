import pytest

from app.text import names_in_text, normalise, read_text

from .conftest import TD1, TD3


def lines(*texts, side=None):
    return [{"text": text, "confidence": 0.9, "side": side} for text in texts]


def test_normalise_removes_accents_and_punctuation():
    assert normalise("Müller-Lüdenscheidt, José") == "MULLER LUDENSCHEIDT JOSE"
    assert normalise("Müller Åsa", expand=True) == "MUELLER AASA"


def test_normalise_transliterates_letters_without_a_base_letter():
    assert normalise("Bjørn Ærø Łukasz Wałęsa Đorđević Þór Weiß") == (
        "BJOERN AEROE LUKASZ WALESA DORDEVIC THOR WEISS"
    )


def test_name_found_in_printed_text():
    printed = lines("PASSPORT UTOPIA", "Surname ERIKSSON", "Given names ANNA MARIA")
    assert names_in_text("ERIKSSON", "ANNA MARIA", printed) == "found"


def test_a_full_name_printed_on_one_line_is_not_mistaken_for_the_mrz():
    printed = lines("UTOPIA", "ERIKSSON ANNA MARIA", "12 AUG 1974", "F")
    assert names_in_text("ERIKSSON", "ANNA MARIA", printed, TD3) == "found"
    # An ID card's last MRZ line is the name alone, so there the line counts only when it is on
    # the other side from the MRZ, which is where cards print the name.
    front = lines("IDENTITY CARD", "UTOPIA", "ERIKSSON ANNA MARIA", "12 AUG 1974", side="front")
    assert names_in_text("ERIKSSON", "ANNA MARIA", front, TD1, mrz_side="back") == "found"
    assert names_in_text("ERIKSSON", "ANNA MARIA", front, TD1, mrz_side="front") == "not-found"


def test_a_surname_printed_alone_is_not_mistaken_for_the_mrz():
    mrz = "I<UTOD231458907<<<<<<<<<<<<<<<\n7408122F1204159UTO<<<<<<<<<<<6\nANDERSSON<<LI<<<<<<<<<<<<<<<<<"
    printed = lines("IDENTITY CARD", "ANDERSSON", "LI", "UTOPIA")
    assert names_in_text("ANDERSSON", "LI", printed, mrz) == "found"


@pytest.mark.parametrize(
    ("surname", "given", "printed_names"),
    [
        ("MUELLER", "JUERGEN", ("Name MÜLLER", "Vorname JÜRGEN")),
        ("MULLER", "JURGEN", ("Name MÜLLER", "Vorname JÜRGEN")),
        ("HANSEN", "BJOERN", ("HANSEN", "BJØRN")),
        ("WALESA", "LUKASZ", ("WAŁĘSA", "ŁUKASZ")),
        ("AASEN", "AASA", ("ÅSEN", "ÅSA")),
    ],
)
def test_transliterated_names_match(surname, given, printed_names):
    printed = lines(*printed_names, "Bundesrepublik", "Personalausweis")
    assert names_in_text(surname, given, printed) == "found"


def test_different_name_is_reported():
    printed = lines("PASSPORT UTOPIA", "Surname ANDERSSON", "Given names ANNA MARIA")
    assert names_in_text("ERIKSSON", "ANNA MARIA", printed) == "not-found"


def test_mrz_lines_do_not_confirm_themselves():
    printed = lines("P<UTOERIKSSON<<ANNA<MARIA<<<<", "PASSPORT", "UTOPIA", "REPUBLIC")
    assert names_in_text("ERIKSSON", "ANNA", printed) == "not-found"


def test_mrz_lines_read_without_fillers_do_not_confirm_themselves():
    printed = lines("PKUTOERIKSSONKKANNAKMARIAKKKKKKKKKKKKKKKKKKK", "PASSPORT", "UTOPIA", "REPUBLIC")
    assert names_in_text("ERIKSSON", "ANNA", printed, TD3) == "not-found"


@pytest.mark.parametrize(
    "read_as", ["P UTO SMITH JOHN", "PUTO SMITH JOHN", "PUTOSMITH JOHN", "PUTOSMITHJOHN", "PUT0 SMITH JOHN"]
)
def test_an_mrz_line_read_with_its_fillers_dropped_does_not_confirm_itself(read_as):
    mrz = "P<UTOSMITH<<JOHN<<<<<<<<<<<<<<<<<<<<<<<<<<<<<\nL898902C36UTO7408122F1204159ZE184226B<<<<<10"
    printed = lines(read_as, "PASSPORT", "UTOPIA", "REPUBLIC OF UTOPIA")
    assert names_in_text("SMITH", "JOHN", printed, mrz) == "not-found"
    assert names_in_text("SMITH", "JOHN", [*printed, *lines("SMITH", "JOHN")], mrz) == "found"


@pytest.mark.parametrize(
    ("surname", "printed_word"),
    [("BERG", "HEIDELBERG"), ("LAND", "DEUTSCHLAND"), ("HOLM", "STOCKHOLM"), ("MARK", "DANMARK"),
     ("STEIN", "LIECHTENSTEIN")],
)  # fmt: skip
def test_a_surname_is_not_found_in_the_ending_of_a_place_name(surname, printed_word):
    printed = lines(printed_word, "Given names ANNA", "PASSPORT", "REISEPASS")
    assert names_in_text(surname, "ANNA", printed) == "not-found"


def test_digits_misread_for_letters_in_short_names():
    printed = lines("Surname WE1", "Given names J0HN", "PASSPORT 2019")
    assert names_in_text("WEI", "JOHN", printed) == "found"
    assert names_in_text("WEN", "JOHN", printed) == "not-found"


def test_label_and_value_read_as_one_word():
    printed = lines("PASSPORTUTOPIA", "SurnameERIKSSON", "Given names ANNA MARIA")
    assert names_in_text("ERIKSSON", "ANNA MARIA", printed) == "found"
    assert names_in_text("LUND", "ANNA", lines("SurnameLUND", "Given names ANNA", "UTOPIA")) == "found"


def test_a_name_inside_another_word_does_not_count():
    printed = lines("NATIONALITY UTOPIAN", "Given names ANNA", "PASSPORT")
    assert names_in_text("NATION", "ANNA", printed) == "not-found"


def test_one_misread_letter_is_tolerated_in_longer_names_only():
    printed = lines("PASSPORT UTOPIA", "Surname ERIKSSON", "Given names ANNE MARIA")
    assert names_in_text("ERLKSSON", "ANNE", printed) == "found"
    assert names_in_text("ERIKSEN", "ANNE", printed) == "not-found"
    assert names_in_text("ERIKSSON", "ANNA", printed) == "not-found"


def test_too_little_latin_text_is_unreadable():
    assert names_in_text("ERIKSSON", "ANNA", lines("паспорт", "12.08.1974")) == "unreadable"
    assert names_in_text(None, None, lines("A B C D E F")) == "unreadable"


def test_reads_printed_text_from_an_image(passport_page):
    text = " ".join(line["text"].upper() for line in read_text(passport_page))
    assert "ERIKSSON" in text and "PASSPORT" in text
