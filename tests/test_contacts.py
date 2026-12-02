from bs4 import BeautifulSoup

from menucheck.contacts import email_of, instagram_of


def soup(h):
    return BeautifulSoup(h, "html.parser")


def test_instagram():
    assert instagram_of(soup('<a href="https://www.instagram.com/MrTokyoPremium/">IG</a>'), "https://s.com/") == "mrtokyopremium"
    assert instagram_of(soup('<a href="https://instagram.com/p/abc123/">post</a><a href="https://instagram.com/eatabowl">x</a>'), "https://s.com/") == "eatabowl"
    assert instagram_of(soup('<a href="https://facebook.com/x">fb</a>'), "https://s.com/") is None


def test_email():
    assert email_of(soup('<a href="mailto:Info@EatABowl.com?subject=hi">Email</a>'), "https://eatabowl.com/") == "info@eatabowl.com"
    assert email_of(soup('<p>Reach us: ramenhouse@gmail.com</p>'), "https://ramen.com/") == "ramenhouse@gmail.com"
    assert email_of(soup('<p>user@example.com and 1234@sentry.wixpress.com</p>'), "https://x.com/") is None
    # the shop's own domain wins
    assert email_of(soup('<a href="mailto:a@gmail.com">a</a><a href="mailto:hi@shop.com">b</a>'), "https://www.shop.com/") == "hi@shop.com"
