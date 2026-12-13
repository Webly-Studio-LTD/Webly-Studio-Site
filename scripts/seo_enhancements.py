#!/usr/bin/env python3
"""Add LocalBusiness schema, FAQ sections, nearby towns, and Areas We Serve to all HTML files."""
import re, json, os, glob

# === Town data ===

TOWNS = {
    'abingdon': 'Abingdon', 'aldermaston': 'Aldermaston', 'aldershot': 'Aldershot',
    'aldworth': 'Aldworth', 'amersham': 'Amersham', 'arborfield': 'Arborfield',
    'ascot': 'Ascot', 'bagshot': 'Bagshot', 'basingstoke': 'Basingstoke',
    'beaconsfield': 'Beaconsfield', 'beenham': 'Beenham', 'benson': 'Benson',
    'berinsfield': 'Berinsfield', 'binfield': 'Binfield', 'bourne-end': 'Bourne End',
    'bracknell': 'Bracknell', 'bray': 'Bray', 'burghfield': 'Burghfield',
    'burnham': 'Burnham', 'calcot': 'Calcot', 'camberley': 'Camberley',
    'caversham': 'Caversham', 'chalfont-st-giles': 'Chalfont St Giles',
    'chalfont-st-peter': 'Chalfont St Peter', 'chesham': 'Chesham',
    'chieveley': 'Chieveley', 'cholsey': 'Cholsey', 'cold-ash': 'Cold Ash',
    'colnbrook': 'Colnbrook', 'compton': 'Compton', 'cookham': 'Cookham',
    'crowthorne': 'Crowthorne', 'datchet': 'Datchet', 'denham': 'Denham',
    'didcot': 'Didcot', 'earley': 'Earley', 'egham': 'Egham', 'eton': 'Eton',
    'farnborough': 'Farnborough', 'farnham': 'Farnham', 'finchampstead': 'Finchampstead',
    'flackwell-heath': 'Flackwell Heath', 'fleet': 'Fleet', 'frimley': 'Frimley',
    'gerrards-cross': 'Gerrards Cross', 'goring-on-thames': 'Goring-on-Thames',
    'hazlemere': 'Hazlemere', 'henley-on-thames': 'Henley-on-Thames',
    'hermitage': 'Hermitage', 'high-wycombe': 'High Wycombe', 'hook': 'Hook',
    'hungerford': 'Hungerford', 'hurst': 'Hurst', 'iver': 'Iver',
    'lambourn': 'Lambourn', 'langley': 'Langley', 'lightwater': 'Lightwater',
    'loudwater': 'Loudwater', 'lower-earley': 'Lower Earley', 'maidenhead': 'Maidenhead',
    'marlow': 'Marlow', 'mortimer': 'Mortimer', 'newbury': 'Newbury',
    'old-windsor': 'Old Windsor', 'pangbourne': 'Pangbourne', 'penn': 'Penn',
    'princes-risborough': 'Princes Risborough', 'purley-on-thames': 'Purley-on-Thames',
    'reading': 'Reading', 'sandhurst': 'Sandhurst', 'shinfield': 'Shinfield',
    'slough': 'Slough', 'sonning': 'Sonning', 'spencers-wood': 'Spencers Wood',
    'staines-upon-thames': 'Staines-upon-Thames', 'streatley': 'Streatley',
    'sunningdale': 'Sunningdale', 'sunninghill': 'Sunninghill',
    'swallowfield': 'Swallowfield', 'tadley': 'Tadley', 'taplow': 'Taplow',
    'thatcham': 'Thatcham', 'theale': 'Theale', 'tilehurst': 'Tilehurst',
    'twyford': 'Twyford', 'virginia-water': 'Virginia Water',
    'wallingford': 'Wallingford', 'warfield': 'Warfield', 'wargrave': 'Wargrave',
    'watlington': 'Watlington', 'weybridge': 'Weybridge',
    'whitchurch-on-thames': 'Whitchurch-on-Thames', 'windlesham': 'Windlesham',
    'windsor': 'Windsor', 'winkfield': 'Winkfield', 'woking': 'Woking',
    'wokingham': 'Wokingham', 'woodley': 'Woodley', 'wraysbury': 'Wraysbury',
    'yateley': 'Yateley',
}

NEARBY = {
    'reading':           ['caversham', 'tilehurst', 'earley', 'woodley', 'calcot'],
    'caversham':         ['reading', 'woodley', 'sonning', 'purley-on-thames', 'pangbourne'],
    'earley':            ['reading', 'woodley', 'wokingham', 'lower-earley', 'shinfield'],
    'woodley':           ['reading', 'earley', 'sonning', 'twyford', 'wokingham'],
    'tilehurst':         ['reading', 'calcot', 'pangbourne', 'purley-on-thames', 'theale'],
    'calcot':            ['reading', 'tilehurst', 'theale', 'shinfield', 'burghfield'],
    'shinfield':         ['reading', 'earley', 'calcot', 'spencers-wood', 'swallowfield'],
    'spencers-wood':     ['shinfield', 'swallowfield', 'arborfield', 'mortimer', 'reading'],
    'swallowfield':      ['shinfield', 'spencers-wood', 'arborfield', 'wokingham', 'mortimer'],
    'sonning':           ['reading', 'woodley', 'twyford', 'wargrave', 'caversham'],
    'twyford':           ['reading', 'woodley', 'sonning', 'wokingham', 'hurst'],
    'hurst':             ['twyford', 'wokingham', 'wargrave', 'sonning', 'earley'],
    'wargrave':          ['twyford', 'hurst', 'sonning', 'henley-on-thames', 'maidenhead'],
    'lower-earley':      ['earley', 'reading', 'wokingham', 'shinfield', 'arborfield'],
    'theale':            ['reading', 'calcot', 'burghfield', 'aldermaston', 'pangbourne'],
    'purley-on-thames':  ['reading', 'caversham', 'tilehurst', 'pangbourne', 'whitchurch-on-thames'],
    'whitchurch-on-thames': ['pangbourne', 'purley-on-thames', 'goring-on-thames', 'streatley', 'reading'],
    'pangbourne':        ['reading', 'tilehurst', 'theale', 'whitchurch-on-thames', 'streatley'],
    'streatley':         ['pangbourne', 'goring-on-thames', 'wallingford', 'whitchurch-on-thames', 'aldworth'],
    'goring-on-thames':  ['streatley', 'pangbourne', 'wallingford', 'cholsey', 'whitchurch-on-thames'],
    'slough':            ['langley', 'colnbrook', 'burnham', 'iver', 'taplow'],
    'langley':           ['slough', 'colnbrook', 'iver', 'datchet', 'windsor'],
    'colnbrook':         ['slough', 'langley', 'iver', 'staines-upon-thames', 'wraysbury'],
    'iver':              ['slough', 'langley', 'colnbrook', 'denham', 'gerrards-cross'],
    'burnham':           ['slough', 'taplow', 'maidenhead', 'beaconsfield', 'gerrards-cross'],
    'taplow':            ['burnham', 'maidenhead', 'slough', 'bourne-end', 'cookham'],
    'datchet':           ['windsor', 'slough', 'langley', 'wraysbury', 'old-windsor'],
    'wraysbury':         ['datchet', 'staines-upon-thames', 'colnbrook', 'old-windsor', 'egham'],
    'windsor':           ['eton', 'old-windsor', 'datchet', 'maidenhead', 'ascot'],
    'eton':              ['windsor', 'slough', 'datchet', 'maidenhead', 'langley'],
    'old-windsor':       ['windsor', 'datchet', 'wraysbury', 'egham', 'staines-upon-thames'],
    'maidenhead':        ['windsor', 'taplow', 'cookham', 'ascot', 'twyford'],
    'bray':              ['maidenhead', 'windsor', 'taplow', 'cookham', 'eton'],
    'cookham':           ['maidenhead', 'taplow', 'bourne-end', 'marlow', 'bray'],
    'ascot':             ['sunningdale', 'sunninghill', 'windsor', 'bracknell', 'winkfield'],
    'sunningdale':       ['ascot', 'sunninghill', 'virginia-water', 'windsor', 'bagshot'],
    'sunninghill':       ['ascot', 'sunningdale', 'windsor', 'windlesham', 'bagshot'],
    'virginia-water':    ['sunningdale', 'egham', 'staines-upon-thames', 'windlesham', 'wraysbury'],
    'bracknell':         ['binfield', 'warfield', 'winkfield', 'sandhurst', 'crowthorne'],
    'binfield':          ['bracknell', 'warfield', 'winkfield', 'ascot', 'wokingham'],
    'warfield':          ['bracknell', 'binfield', 'winkfield', 'ascot', 'sandhurst'],
    'winkfield':         ['bracknell', 'warfield', 'ascot', 'windsor', 'sunningdale'],
    'sandhurst':         ['bracknell', 'crowthorne', 'camberley', 'yateley', 'finchampstead'],
    'crowthorne':        ['bracknell', 'sandhurst', 'finchampstead', 'arborfield', 'wokingham'],
    'arborfield':        ['wokingham', 'crowthorne', 'finchampstead', 'swallowfield', 'spencers-wood'],
    'finchampstead':     ['wokingham', 'crowthorne', 'sandhurst', 'arborfield', 'yateley'],
    'wokingham':         ['earley', 'twyford', 'arborfield', 'finchampstead', 'wargrave'],
    'newbury':           ['thatcham', 'hungerford', 'cold-ash', 'hermitage', 'chieveley'],
    'thatcham':          ['newbury', 'cold-ash', 'hermitage', 'aldermaston', 'beenham'],
    'hungerford':        ['newbury', 'lambourn', 'aldworth', 'chieveley', 'basingstoke'],
    'lambourn':          ['hungerford', 'newbury', 'aldworth', 'compton', 'chieveley'],
    'cold-ash':          ['newbury', 'thatcham', 'hermitage', 'compton', 'chieveley'],
    'hermitage':         ['newbury', 'cold-ash', 'chieveley', 'compton', 'thatcham'],
    'chieveley':         ['newbury', 'hermitage', 'compton', 'hungerford', 'thatcham'],
    'compton':           ['newbury', 'hermitage', 'cold-ash', 'streatley', 'aldworth'],
    'aldworth':          ['streatley', 'compton', 'lambourn', 'hermitage', 'goring-on-thames'],
    'aldermaston':       ['thatcham', 'theale', 'burghfield', 'beenham', 'tadley'],
    'burghfield':        ['reading', 'theale', 'aldermaston', 'mortimer', 'calcot'],
    'mortimer':          ['burghfield', 'spencers-wood', 'aldermaston', 'tadley', 'shinfield'],
    'beenham':           ['thatcham', 'aldermaston', 'mortimer', 'burghfield', 'theale'],
    'camberley':         ['frimley', 'bagshot', 'sandhurst', 'lightwater', 'yateley'],
    'frimley':           ['camberley', 'bagshot', 'sandhurst', 'aldershot', 'fleet'],
    'bagshot':           ['camberley', 'frimley', 'lightwater', 'windlesham', 'ascot'],
    'lightwater':        ['bagshot', 'camberley', 'windlesham', 'frimley', 'sunningdale'],
    'windlesham':        ['bagshot', 'lightwater', 'sunningdale', 'sunninghill', 'camberley'],
    'egham':             ['staines-upon-thames', 'virginia-water', 'wraysbury', 'old-windsor', 'windsor'],
    'staines-upon-thames': ['egham', 'wraysbury', 'colnbrook', 'virginia-water', 'old-windsor'],
    'weybridge':         ['staines-upon-thames', 'egham', 'woking', 'virginia-water', 'camberley'],
    'woking':            ['camberley', 'frimley', 'weybridge', 'staines-upon-thames', 'egham'],
    'basingstoke':       ['hook', 'tadley', 'newbury', 'fleet', 'aldershot'],
    'hook':              ['basingstoke', 'fleet', 'yateley', 'farnborough', 'aldershot'],
    'tadley':            ['basingstoke', 'aldermaston', 'mortimer', 'newbury', 'hook'],
    'fleet':             ['hook', 'farnborough', 'basingstoke', 'yateley', 'frimley'],
    'farnborough':       ['fleet', 'aldershot', 'yateley', 'camberley', 'frimley'],
    'aldershot':         ['farnborough', 'fleet', 'frimley', 'camberley', 'basingstoke'],
    'yateley':           ['sandhurst', 'camberley', 'farnborough', 'fleet', 'finchampstead'],
    'farnham':           ['aldershot', 'fleet', 'farnborough', 'basingstoke', 'camberley'],
    'oxford':            ['abingdon', 'didcot', 'watlington', 'benson', 'berinsfield'],
    'abingdon':          ['oxford', 'didcot', 'wallingford', 'berinsfield', 'benson'],
    'didcot':            ['abingdon', 'wallingford', 'benson', 'cholsey', 'oxford'],
    'wallingford':       ['didcot', 'abingdon', 'goring-on-thames', 'streatley', 'cholsey'],
    'cholsey':           ['wallingford', 'didcot', 'goring-on-thames', 'benson', 'streatley'],
    'benson':            ['wallingford', 'cholsey', 'didcot', 'watlington', 'berinsfield'],
    'berinsfield':       ['abingdon', 'oxford', 'benson', 'wallingford', 'didcot'],
    'watlington':        ['wallingford', 'benson', 'oxford', 'henley-on-thames', 'didcot'],
    'henley-on-thames':  ['wargrave', 'marlow', 'goring-on-thames', 'wallingford', 'watlington'],
    'marlow':            ['bourne-end', 'cookham', 'henley-on-thames', 'high-wycombe', 'maidenhead'],
    'bourne-end':        ['marlow', 'cookham', 'taplow', 'flackwell-heath', 'maidenhead'],
    'high-wycombe':      ['marlow', 'beaconsfield', 'hazlemere', 'flackwell-heath', 'loudwater'],
    'beaconsfield':      ['gerrards-cross', 'iver', 'burnham', 'high-wycombe', 'amersham'],
    'gerrards-cross':    ['beaconsfield', 'denham', 'iver', 'chalfont-st-peter', 'chalfont-st-giles'],
    'chalfont-st-giles': ['chalfont-st-peter', 'amersham', 'gerrards-cross', 'beaconsfield', 'denham'],
    'chalfont-st-peter': ['chalfont-st-giles', 'gerrards-cross', 'denham', 'iver', 'amersham'],
    'denham':            ['gerrards-cross', 'iver', 'chalfont-st-peter', 'slough', 'beaconsfield'],
    'amersham':          ['chesham', 'chalfont-st-giles', 'beaconsfield', 'chalfont-st-peter', 'high-wycombe'],
    'chesham':           ['amersham', 'chalfont-st-giles', 'beaconsfield', 'princes-risborough', 'high-wycombe'],
    'flackwell-heath':   ['high-wycombe', 'bourne-end', 'loudwater', 'marlow', 'beaconsfield'],
    'loudwater':         ['high-wycombe', 'flackwell-heath', 'beaconsfield', 'marlow', 'hazlemere'],
    'hazlemere':         ['high-wycombe', 'beaconsfield', 'loudwater', 'chesham', 'amersham'],
    'penn':              ['high-wycombe', 'beaconsfield', 'hazlemere', 'chesham', 'amersham'],
    'princes-risborough': ['high-wycombe', 'chesham', 'amersham', 'watlington', 'oxford'],
}

REGIONS = {
    'Berkshire': [
        'reading', 'slough', 'windsor', 'maidenhead', 'bracknell', 'newbury', 'wokingham',
        'thatcham', 'sandhurst', 'ascot', 'sunningdale', 'sunninghill', 'crowthorne',
        'twyford', 'woodley', 'earley', 'caversham', 'tilehurst', 'calcot', 'theale',
        'pangbourne', 'hungerford', 'lambourn', 'mortimer', 'burghfield', 'aldermaston',
        'arborfield', 'finchampstead', 'shinfield', 'spencers-wood', 'swallowfield',
        'binfield', 'warfield', 'winkfield', 'eton', 'datchet', 'old-windsor', 'wraysbury',
        'langley', 'colnbrook', 'cookham', 'bray', 'sonning', 'cold-ash', 'compton',
        'hermitage', 'chieveley', 'streatley', 'aldworth', 'beenham',
        'purley-on-thames', 'whitchurch-on-thames', 'lower-earley', 'hurst', 'wargrave',
    ],
    'Surrey': ['staines-upon-thames', 'egham', 'virginia-water', 'camberley', 'frimley', 'bagshot', 'lightwater', 'windlesham', 'weybridge', 'woking'],
    'Hampshire': ['basingstoke', 'hook', 'fleet', 'farnborough', 'aldershot', 'yateley', 'tadley', 'farnham'],
    'Oxfordshire': ['henley-on-thames', 'wallingford', 'didcot', 'abingdon', 'oxford', 'watlington', 'goring-on-thames', 'cholsey', 'benson', 'berinsfield'],
    'Buckinghamshire': ['marlow', 'high-wycombe', 'beaconsfield', 'gerrards-cross', 'burnham', 'taplow', 'bourne-end', 'iver', 'amersham', 'chesham', 'chalfont-st-giles', 'chalfont-st-peter', 'denham', 'hazlemere', 'loudwater', 'flackwell-heath', 'penn', 'princes-risborough'],
}


# === Builders ===

def local_business_schema(city=None, slug=None):
    if city and slug:
        return {
            "@context": "https://schema.org",
            "@type": "ProfessionalService",
            "name": "Web-ly",
            "description": f"Affordable web design for small businesses in {city}. Web-ly builds professional websites that get you found online.",
            "url": f"https://web-ly.co.uk/web-design-{slug}.html",
            "email": "hello@web-ly.co.uk",
            "address": {"@type": "PostalAddress", "addressRegion": "Berkshire", "addressCountry": "GB"},
            "areaServed": {"@type": "City", "name": city},
            "serviceType": ["Web Design", "Software Development", "Digital Invitations"],
            "priceRange": "££",
        }
    return {
        "@context": "https://schema.org",
        "@type": "ProfessionalService",
        "name": "Web-ly",
        "description": "Affordable web design, digital invitations, and custom software for small businesses in Berkshire and surrounding areas.",
        "url": "https://web-ly.co.uk",
        "email": "hello@web-ly.co.uk",
        "address": {"@type": "PostalAddress", "addressRegion": "Berkshire", "addressCountry": "GB"},
        "areaServed": ["Berkshire", "Surrey", "Hampshire", "Oxfordshire", "Buckinghamshire"],
        "serviceType": ["Web Design", "Software Development", "Digital Invitations"],
        "priceRange": "££",
    }


def faq_schema(city):
    return {
        "@context": "https://schema.org",
        "@type": "FAQPage",
        "mainEntity": [
            {
                "@type": "Question",
                "name": f"How much does web design cost in {city}?",
                "acceptedAnswer": {"@type": "Answer", "text": f"Web design costs vary depending on the size and complexity of your project. At Web-ly, we offer transparent, affordable pricing for {city} businesses with no hidden costs. Get in touch for a free, no-obligation quote."}
            },
            {
                "@type": "Question",
                "name": f"How long does it take to build a website for my {city} business?",
                "acceptedAnswer": {"@type": "Answer", "text": f"Most small business websites take 2–4 weeks from brief to launch. We work efficiently to get your {city} business online quickly without cutting corners on quality."}
            },
            {
                "@type": "Question",
                "name": f"Do you offer local SEO with web design in {city}?",
                "acceptedAnswer": {"@type": "Answer", "text": f"Yes — every website we build for {city} businesses is optimised for local search from the ground up, including meta tags, fast loading, mobile-first design, and local keyword targeting."}
            },
            {
                "@type": "Question",
                "name": f"Can you build an e-commerce website for my {city} business?",
                "acceptedAnswer": {"@type": "Answer", "text": f"Absolutely. We build e-commerce websites for {city} businesses of all sizes — from simple product catalogues to full online shops with payment processing and inventory management."}
            },
        ]
    }


def schema_tag(data):
    return f'<script type="application/ld+json">\n{json.dumps(data, indent=2)}\n</script>'


def faq_html(city):
    faqs = [
        (f"How much does web design cost in {city}?",
         f"Web design costs vary depending on the size and complexity of your project. At Web-ly, we offer transparent, affordable pricing for {city} businesses with no hidden costs. <a href=\"contact.html\" class=\"text-primary hover:underline\">Get in touch for a free quote.</a>"),
        (f"How long does it take to build a website for my {city} business?",
         f"Most small business websites take 2–4 weeks from brief to launch. We work efficiently to get your {city} business online quickly without cutting corners on quality."),
        (f"Do you offer local SEO with web design in {city}?",
         f"Yes — every website we build for {city} businesses is optimised for local search from the ground up, including meta tags, fast loading, mobile-first design, and local keyword targeting."),
        (f"Can you build an e-commerce website for my {city} business?",
         f"Absolutely. We build e-commerce websites for {city} businesses of all sizes — from simple product catalogues to full online shops with payment processing and inventory management."),
    ]
    items = ''.join(f'''
    <div class="bg-surface-container-high rounded-2xl border border-outline-variant/30 overflow-hidden">
      <details>
        <summary class="px-8 py-6 font-headline-md text-[18px] text-primary cursor-pointer list-none flex justify-between items-center gap-4">
          {q}
          <span class="material-symbols-outlined text-secondary shrink-0">expand_more</span>
        </summary>
        <p class="px-8 pb-6 font-body-md text-on-surface-variant">{a}</p>
      </details>
    </div>''' for q, a in faqs)
    return f'''
  <section class="max-w-container-max-width mx-auto px-gutter py-section-gap-mobile md:py-section-gap-desktop">
    <div class="text-center mb-12 space-y-4">
      <span class="font-label-md text-label-md text-secondary uppercase tracking-widest">FAQ</span>
      <h2 class="font-headline-lg text-headline-lg text-primary">Common Questions from {city} Businesses</h2>
    </div>
    <div class="max-w-3xl mx-auto space-y-4">
{items}
    </div>
    {schema_tag(faq_schema(city))}
  </section>
'''


def nearby_html(slug):
    neighbours = NEARBY.get(slug, [])
    valid = [(s, TOWNS[s]) for s in neighbours if s in TOWNS]
    if not valid:
        return ''
    links = ''.join(
        f'<a href="web-design-{s}.html" class="bg-surface-container-high border border-outline-variant/30 rounded-full px-6 py-3 font-label-md text-on-surface hover:text-primary hover:border-primary transition-colors">{name}</a>'
        for s, name in valid
    )
    return f'''
  <section class="bg-surface py-section-gap-mobile md:py-section-gap-desktop">
    <div class="max-w-container-max-width mx-auto px-gutter text-center space-y-8">
      <h2 class="font-headline-lg text-headline-lg text-primary">Also Serving Nearby Areas</h2>
      <div class="flex flex-wrap justify-center gap-3">
        {links}
      </div>
    </div>
  </section>
'''


def areas_we_serve_html():
    sections = ''
    for region, slugs in REGIONS.items():
        valid = [(s, TOWNS[s]) for s in slugs if s in TOWNS]
        links = ''.join(
            f'<a href="web-design-{s}.html" class="font-body-md text-on-surface-variant hover:text-primary transition-colors text-sm">{name}</a>'
            for s, name in valid
        )
        sections += f'''
      <div class="space-y-4">
        <h3 class="font-label-md text-label-md text-secondary uppercase tracking-widest">{region}</h3>
        <div class="flex flex-wrap gap-x-6 gap-y-2">
          {links}
        </div>
      </div>'''
    return f'''
  <section class="bg-surface py-section-gap-mobile md:py-section-gap-desktop">
    <div class="max-w-container-max-width mx-auto px-gutter">
      <div class="text-center mb-16 space-y-4">
        <span class="font-label-md text-label-md text-secondary uppercase tracking-widest">Coverage</span>
        <h2 class="font-headline-lg text-headline-lg text-primary">Areas We Serve</h2>
        <p class="font-body-lg text-body-lg text-on-surface-variant max-w-2xl mx-auto">We build websites for small businesses across Berkshire and the surrounding counties.</p>
      </div>
      <div class="space-y-10">
{sections}
      </div>
    </div>
  </section>
'''


# === Processors ===

CTA_PATTERN = re.compile(
    r'(\s*<section[^>]*>\s*<div[^>]*bg-primary[^>]*rounded-\[3rem\])',
    re.DOTALL
)

def process_location(path, slug, city):
    with open(path, 'r', encoding='utf-8') as f:
        content = f.read()

    # 1. Add LocalBusiness schema in <head>
    schema = schema_tag(local_business_schema(city, slug))
    if 'application/ld+json' not in content:
        content = content.replace('</head>', f'{schema}\n</head>')

    # 2. Insert FAQ + nearby before the CTA (bg-primary banner) section
    faq = faq_html(city)
    nearby = nearby_html(slug)
    insert = faq + nearby

    m = CTA_PATTERN.search(content)
    if m:
        content = content[:m.start()] + insert + content[m.start():]
    else:
        content = content.replace('</main>', insert + '\n</main>')

    with open(path, 'w', encoding='utf-8') as f:
        f.write(content)


def process_core(path):
    with open(path, 'r', encoding='utf-8') as f:
        content = f.read()

    if 'application/ld+json' not in content:
        schema = schema_tag(local_business_schema())
        content = content.replace('</head>', f'{schema}\n</head>')
        with open(path, 'w', encoding='utf-8') as f:
            f.write(content)


def process_index(path):
    with open(path, 'r', encoding='utf-8') as f:
        content = f.read()

    if 'Areas We Serve' not in content:
        areas = areas_we_serve_html()
        m = CTA_PATTERN.search(content)
        if m:
            content = content[:m.start()] + areas + content[m.start():]
        with open(path, 'w', encoding='utf-8') as f:
            f.write(content)


# === Run ===

base = '/home/user/Web-ly'
core_pages = ['index.html', 'web-design.html', 'software.html', 'invitations.html', 'portfolio.html', 'pricing.html', 'contact.html']

# Core pages - schema only
for page in core_pages:
    process_core(os.path.join(base, page))
    print(f'  schema: {page}')

# Index - also add areas we serve
process_index(os.path.join(base, 'index.html'))
print('  areas-we-serve: index.html')

# Location pages - schema + FAQ + nearby
count = 0
for path in sorted(glob.glob(os.path.join(base, 'web-design-*.html'))):
    fname = os.path.basename(path)
    slug = fname.replace('web-design-', '').replace('.html', '')
    if slug not in TOWNS:
        print(f'  SKIP (unknown slug): {fname}')
        continue
    city = TOWNS[slug]
    process_location(path, slug, city)
    count += 1

print(f'\nDone. {count} location pages + {len(core_pages)} core pages updated.')
