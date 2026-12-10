from datetime import date

from fastmrz import FastMRZ

from app.mrz import read_mrz, to_result

from .conftest import TD1, TD3


def parse(text, today=date(2026, 12, 9)):
    return to_result(FastMRZ().get_details(text, input_type="text"), today)


def test_maps_a_passport_mrz():
    result = parse(TD3)
    assert result["found"] and result["valid"]
    assert result["format"] == "TD3"
    assert result["surname"] == "ERIKSSON" and result["givenNames"] == "ANNA MARIA"
    assert result["documentNumber"] == "L898902C3"
    assert result["birthDate"] == "1974-08-12"
    assert result["expiryDate"] == "2012-04-15"
    assert result["expired"] is True
    assert result["issuingCountry"] == "UTO" and result["sex"] == "F"


def test_maps_an_id_card_mrz():
    result = parse(TD1)
    assert result["valid"] and result["format"] == "TD1"
    assert result["documentNumber"] == "D23145890"


def test_not_expired_before_the_expiry_date():
    assert parse(TD3, today=date(2012, 4, 15))["expired"] is False


def test_a_wrong_check_digit_is_invalid():
    result = parse(TD3.replace("L898902C3", "L898902C4"))
    assert result["found"] and not result["valid"]
    assert "checksum" in result["problem"]


def test_no_mrz():
    result = to_result({"status": "FAILURE", "status_message": "No MRZ detected"})
    assert result == {"found": False, "valid": False, "problem": "No MRZ detected"}


def test_reads_the_mrz_from_an_image(passport_page):
    result = read_mrz(passport_page)
    assert result["found"] and result["valid"]
    # The fields protected by check digits. Names are not, and the test page is not printed in
    # the OCR-B typeface, so they are not asserted here.
    assert result["documentNumber"] == "L898902C3"
    assert result["birthDate"] == "1974-08-12"
    assert result["expiryDate"] == "2012-04-15"
