#!/usr/bin/env python3
"""Update all HTML files: swap Tailwind CDN for built CSS, fix fonts, fix images."""
import re
import glob
import os

FONTS_PRECONNECT = (
    '<link rel="preconnect" href="https://fonts.googleapis.com"/>\n'
    '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin/>\n'
)

FONT_MAIN = 'https://fonts.googleapis.com/css2?family=Playfair+Display:wght@600;700&family=Plus+Jakarta+Sans:wght@400;600;700&display=swap'
FONT_MAIN_SHORT = 'https://fonts.googleapis.com/css2?family=Playfair+Display:wght@600;700&family=Plus+Jakarta+Sans:wght@400;600&display=swap'
FONT_ICONS = 'https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:wght,FILL@100..700,0..1&display=swap'

def make_async_font(url):
    return (
        f'<link rel="preload" as="style" href="{url}" '
        f'onload="this.onload=null;this.rel=\'stylesheet\'"/>\n'
        f'<noscript><link rel="stylesheet" href="{url}"/></noscript>'
    )

def process_file(path):
    with open(path, 'r', encoding='utf-8') as f:
        content = f.read()

    original = content

    # 1. Remove Tailwind CDN script tag
    content = re.sub(
        r'<script src="https://cdn\.tailwindcss\.com[^"]*"></script>\n?',
        '',
        content
    )

    # 2. Remove inline tailwind-config script block
    content = re.sub(
        r'<script id="tailwind-config">.*?</script>\n?',
        '',
        content,
        flags=re.DOTALL
    )

    # 3. Remove inline <style> block (grain/plum-shadow - now in built CSS)
    content = re.sub(
        r'<style>\n?\.grain-overlay.*?</style>\n?',
        '',
        content,
        flags=re.DOTALL
    )

    # 4. Fix font loading — make async, add preconnect before first font link
    # Replace blocking font links with async versions
    for font_url in [FONT_MAIN, FONT_MAIN_SHORT]:
        blocking = f'<link href="{font_url}" rel="stylesheet"/>'
        if blocking in content:
            content = content.replace(
                blocking,
                FONTS_PRECONNECT + make_async_font(font_url)
            )

    blocking_icons = f'<link href="{FONT_ICONS}" rel="stylesheet"/>'
    if blocking_icons in content:
        content = content.replace(blocking_icons, make_async_font(FONT_ICONS))

    # 5. Add built CSS link before </head> if not already present
    if 'href="/style.css"' not in content:
        content = content.replace('</head>', '<link rel="stylesheet" href="/style.css"/>\n</head>')

    # 6. Image attributes: fetchpriority on first img, loading=lazy on rest
    imgs = list(re.finditer(r'<img\b([^>]*)>', content))
    if imgs:
        # First img — add fetchpriority=high if not present
        first = imgs[0]
        img_tag = first.group(0)
        if 'fetchpriority' not in img_tag:
            new_tag = img_tag.replace('<img ', '<img fetchpriority="high" ')
            content = content[:first.start()] + new_tag + content[first.end():]

        # Re-scan after first replacement
        imgs = list(re.finditer(r'<img\b([^>]*)>', content))
        for img_match in imgs[1:]:
            img_tag = img_match.group(0)
            if 'loading=' not in img_tag:
                new_tag = img_tag.replace('<img ', '<img loading="lazy" ')
                content = content[:img_match.start()] + new_tag + content[img_match.end():]
                # Re-scan from scratch after each replacement to keep offsets valid
                imgs = list(re.finditer(r'<img\b([^>]*)>', content))
                break  # restart loop with fresh scan

        # Final pass: lazy load all remaining imgs after first
        final_imgs = list(re.finditer(r'<img\b([^>]*)>', content))
        result_parts = []
        last_end = 0
        for i, m in enumerate(final_imgs):
            result_parts.append(content[last_end:m.start()])
            tag = m.group(0)
            if i > 0 and 'loading=' not in tag:
                tag = tag.replace('<img ', '<img loading="lazy" ')
            result_parts.append(tag)
            last_end = m.end()
        result_parts.append(content[last_end:])
        content = ''.join(result_parts)

    if content != original:
        with open(path, 'w', encoding='utf-8') as f:
            f.write(content)
        return True
    return False

html_files = glob.glob('/home/user/Web-ly/*.html')
updated = 0
for path in sorted(html_files):
    if process_file(path):
        updated += 1
        print(f'  updated: {os.path.basename(path)}')

print(f'\nDone. {updated}/{len(html_files)} files updated.')
