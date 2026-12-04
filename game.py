"""
STAR RAIDER - یک بازی فضایی با pygame-ce
کنترل: فلش‌ها یا WASD برای حرکت، SPACE برای شلیک، ESC برای خروج
هدف: دشمنان رو نابود کن، امتیاز جمع کن، از برخورد فرار کن!
"""

import pygame
import random
import math
import sys
import os
import json
import datetime
import hashlib
import hmac
import secrets


def _disable_console_quickedit():
    """Stop the Windows console from freezing the game when it is clicked."""
    if os.name != "nt":
        return
    try:
        import ctypes
        kernel32 = ctypes.windll.kernel32
        handle = kernel32.GetStdHandle(-10)  # STD_INPUT_HANDLE
        mode = ctypes.c_uint32()
        if not kernel32.GetConsoleMode(handle, ctypes.byref(mode)):
            return
        enable_extended_flags = 0x0080
        enable_quick_edit_mode = 0x0040
        new_mode = (mode.value | enable_extended_flags) & ~enable_quick_edit_mode
        kernel32.SetConsoleMode(handle, new_mode)
    except Exception:
        pass


_disable_console_quickedit()

pygame.init()

# ---------- تنظیمات ----------
WIDTH, HEIGHT = 800, 600
FPS = 60

# فایل ذخیره حساب‌ها و امتیازها (کنار همین فایل بازی)
ACCOUNTS_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "accounts.json")
MAX_SCORES = 10
NAME_MAX_LEN = 12
PASSWORD_MIN_LEN = 3
PBKDF2_ITERATIONS = 120000
MAX_PARTICLES = 420

# رنگ‌ها
BLACK = (8, 8, 20)
WHITE = (255, 255, 255)
CYAN = (0, 255, 255)
YELLOW = (255, 230, 0)
RED = (255, 60, 60)
GREEN = (60, 255, 120)
PURPLE = (180, 80, 255)
ORANGE = (255, 150, 40)

screen = pygame.display.set_mode((WIDTH, HEIGHT))
pygame.display.set_caption("STAR RAIDER")
clock = pygame.time.Clock()

font_big = pygame.font.SysFont("consolas", 64, bold=True)
font_med = pygame.font.SysFont("consolas", 32, bold=True)
font_small = pygame.font.SysFont("consolas", 20)


# ---------- پس‌زمینه ستاره‌ای ----------
class Star:
    def __init__(self):
        self.x = random.uniform(0, WIDTH)
        self.y = random.uniform(0, HEIGHT)
        self.speed = random.uniform(0.5, 3)
        self.size = random.choice([1, 1, 1, 2, 2, 3])

    def update(self):
        self.y += self.speed
        if self.y > HEIGHT:
            self.y = 0
            self.x = random.uniform(0, WIDTH)

    def draw(self, surf):
        brightness = min(255, 120 + self.speed * 40)
        color = (brightness, brightness, brightness)
        pygame.draw.circle(surf, color, (int(self.x), int(self.y)), self.size)


stars = [Star() for _ in range(120)]


# ---------- ذرات (انفجار) ----------
class Particle:
    def __init__(self, x, y, color):
        self.x, self.y = x, y
        angle = random.uniform(0, math.pi * 2)
        speed = random.uniform(1, 6)
        self.vx = math.cos(angle) * speed
        self.vy = math.sin(angle) * speed
        self.life = random.randint(20, 40)
        self.max_life = self.life
        self.color = color
        self.size = random.uniform(1.5, 4)

    def update(self):
        self.x += self.vx
        self.y += self.vy
        self.vx *= 0.96
        self.vy *= 0.96
        self.life -= 1

    def draw(self, surf):
        if self.life <= 0:
            return
        alpha = self.life / self.max_life
        r = max(1, int(self.size * alpha))
        s = pygame.Surface((r * 2, r * 2), pygame.SRCALPHA)
        col = (*self.color, int(255 * alpha))
        pygame.draw.circle(s, col, (r, r), r)
        surf.blit(s, (self.x - r, self.y - r))


particles = []


def spawn_explosion(x, y, color, count=18):
    for _ in range(count):
        if len(particles) >= MAX_PARTICLES:
            break
        particles.append(Particle(x, y, color))


# ---------- بازیکن ----------
class Player:
    def __init__(self):
        self.x = WIDTH // 2
        self.y = HEIGHT - 80
        self.w, self.h = 40, 40
        self.speed = 6
        self.cooldown = 0
        self.lives = 3
        self.invincible = 0
        self.thrust_timer = 0

    @property
    def rect(self):
        return pygame.Rect(self.x - self.w // 2, self.y - self.h // 2, self.w, self.h)

    def update(self, keys):
        if keys[pygame.K_LEFT] or keys[pygame.K_a]:
            self.x -= self.speed
        if keys[pygame.K_RIGHT] or keys[pygame.K_d]:
            self.x += self.speed
        if keys[pygame.K_UP] or keys[pygame.K_w]:
            self.y -= self.speed
        if keys[pygame.K_DOWN] or keys[pygame.K_s]:
            self.y += self.speed

        self.x = max(self.w // 2, min(WIDTH - self.w // 2, self.x))
        self.y = max(self.h // 2, min(HEIGHT - self.h // 2, self.y))

        if self.cooldown > 0:
            self.cooldown -= 1
        if self.invincible > 0:
            self.invincible -= 1
        self.thrust_timer += 1

    def shoot(self, bullets):
        if self.cooldown <= 0:
            bullets.append(Bullet(self.x - 12, self.y, -1, CYAN))
            bullets.append(Bullet(self.x + 12, self.y, -1, CYAN))
            self.cooldown = 10

    def draw(self, surf):
        if self.invincible > 0 and self.invincible % 6 < 3:
            return  # چشمک‌زدن هنگام آسیب‌ناپذیری

        x, y = self.x, self.y
        # بدنه سفینه (مثلث‌گونه)
        points = [
            (x, y - 22),
            (x - 18, y + 16),
            (x - 8, y + 10),
            (x, y + 16),
            (x + 8, y + 10),
            (x + 18, y + 16),
        ]
        pygame.draw.polygon(surf, CYAN, points)
        pygame.draw.polygon(surf, WHITE, points, 2)
        # هسته مرکزی
        pygame.draw.circle(surf, YELLOW, (int(x), int(y - 2)), 5)

        # شعله موتور
        flame_len = 10 + 4 * math.sin(self.thrust_timer * 0.5)
        flame = [(x - 8, y + 16), (x + 8, y + 16), (x, y + 16 + flame_len)]
        pygame.draw.polygon(surf, ORANGE, flame)


# ---------- گلوله ----------
class Bullet:
    def __init__(self, x, y, direction, color, speed=9):
        self.x, self.y = x, y
        self.direction = direction  # -1 بالا (بازیکن), 1 پایین (دشمن)
        self.speed = speed
        self.color = color
        self.r = 4

    @property
    def rect(self):
        return pygame.Rect(self.x - self.r, self.y - self.r, self.r * 2, self.r * 2)

    def update(self):
        self.y += self.speed * self.direction

    def draw(self, surf):
        pygame.draw.circle(surf, self.color, (int(self.x), int(self.y)), self.r)
        pygame.draw.circle(surf, WHITE, (int(self.x), int(self.y)), self.r, 1)

    def offscreen(self):
        return self.y < -10 or self.y > HEIGHT + 10


# ---------- دشمن ----------
class Enemy:
    def __init__(self, level):
        self.x = random.uniform(40, WIDTH - 40)
        self.y = -30
        kind = random.choices(["basic", "zigzag", "shooter"], weights=[5, 3, 2])[0]
        self.kind = kind
        self.t = 0

        if kind == "basic":
            self.speed = random.uniform(1.5, 2.5) + level * 0.15
            self.color = RED
            self.hp = 1
            self.size = 18
            self.score = 10
        elif kind == "zigzag":
            self.speed = random.uniform(1.8, 2.6) + level * 0.15
            self.color = PURPLE
            self.hp = 2
            self.size = 20
            self.score = 20
        else:  # shooter
            self.speed = random.uniform(1.0, 1.6) + level * 0.1
            self.color = ORANGE
            self.hp = 3
            self.size = 22
            self.score = 30
            self.shoot_cd = random.randint(60, 120)

    @property
    def rect(self):
        return pygame.Rect(self.x - self.size, self.y - self.size, self.size * 2, self.size * 2)

    def update(self, bullets_enemy):
        self.t += 1
        self.y += self.speed
        if self.kind == "zigzag":
            self.x += math.sin(self.t * 0.1) * 3
        if self.kind == "shooter":
            self.shoot_cd -= 1
            if self.shoot_cd <= 0 and self.y > 0:
                bullets_enemy.append(Bullet(self.x, self.y, 1, RED, speed=5))
                self.shoot_cd = random.randint(70, 130)

    def draw(self, surf):
        x, y, s = self.x, self.y, self.size
        if self.kind == "basic":
            pts = [(x, y + s), (x - s, y - s), (x + s, y - s)]
            pygame.draw.polygon(surf, self.color, pts)
            pygame.draw.polygon(surf, WHITE, pts, 2)
        elif self.kind == "zigzag":
            pygame.draw.circle(surf, self.color, (int(x), int(y)), s)
            pygame.draw.circle(surf, WHITE, (int(x), int(y)), s, 2)
        else:
            rect = pygame.Rect(x - s, y - s, s * 2, s * 2)
            pygame.draw.rect(surf, self.color, rect, border_radius=6)
            pygame.draw.rect(surf, WHITE, rect, 2, border_radius=6)

    def offscreen(self):
        return self.y > HEIGHT + 50


# ---------- قدرت ویژه (Power-up) ----------
class PowerUp:
    def __init__(self, x, y):
        self.x, self.y = x, y
        self.speed = 2
        self.size = 12
        self.t = 0

    @property
    def rect(self):
        return pygame.Rect(self.x - self.size, self.y - self.size, self.size * 2, self.size * 2)

    def update(self):
        self.y += self.speed
        self.t += 1

    def draw(self, surf):
        pulse = 3 * math.sin(self.t * 0.2)
        pygame.draw.circle(surf, GREEN, (int(self.x), int(self.y)), int(self.size + pulse))
        pygame.draw.circle(surf, WHITE, (int(self.x), int(self.y)), int(self.size + pulse), 2)
        txt = font_small.render("+", True, WHITE)
        surf.blit(txt, (self.x - txt.get_width() // 2, self.y - txt.get_height() // 2))

    def offscreen(self):
        return self.y > HEIGHT + 30


# ---------- حالت‌های بازی ----------
STATE_LOGIN = "login"
STATE_MENU = "menu"
STATE_PLAY = "play"
STATE_GAMEOVER = "gameover"
STATE_SCORES = "scores"


# ---------- حساب‌ها و جدول امتیازها ----------
def load_accounts():
    """دیکشنری حساب‌ها را می‌خواند (کلید = نام کاربری با حروف کوچک)."""
    try:
        with open(ACCOUNTS_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
        accounts = data.get("accounts")
        return accounts if isinstance(accounts, dict) else {}
    except (OSError, ValueError, AttributeError):
        return {}


def save_accounts(accounts):
    try:
        with open(ACCOUNTS_FILE, "w", encoding="utf-8") as f:
            json.dump({"accounts": accounts}, f, ensure_ascii=False, indent=2)
    except OSError:
        pass


def hash_password(password, salt=None):
    """رمز عبور را با PBKDF2-SHA256 و نمک تصادفی هش می‌کند."""
    if salt is None:
        salt = secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), bytes.fromhex(salt), PBKDF2_ITERATIONS
    )
    return salt, digest.hex()


def verify_password(password, account):
    try:
        salt, expected = account["salt"], account["password"]
        _, actual = hash_password(password, salt)
    except (KeyError, TypeError, ValueError):
        return False
    return hmac.compare_digest(actual, expected)


def valid_username(name):
    if not (1 <= len(name) <= NAME_MAX_LEN):
        return False
    return all(ch.isalnum() or ch in "_-" for ch in name)


def register_account(accounts, username, password):
    """حساب جدید می‌سازد؛ خروجی: (کلید حساب یا None، پیام خطا)."""
    name = username.strip()
    key = name.lower()
    if not valid_username(key):
        return None, f"Username: 1-{NAME_MAX_LEN} letters, numbers, _ or -"
    if key in accounts:
        return None, "Username already taken"
    if len(password) < PASSWORD_MIN_LEN:
        return None, f"Password must be at least {PASSWORD_MIN_LEN} characters"
    salt, digest = hash_password(password)
    accounts[key] = {
        "display": name,
        "salt": salt,
        "password": digest,
        "scores": [],
    }
    save_accounts(accounts)
    return key, ""


def add_score(accounts, key, score, level):
    """امتیاز این بازی را به حساب اضافه و ۱۰ امتیاز برتر را نگه می‌دارد."""
    account = accounts.get(key)
    if account is None:
        return
    account.setdefault("scores", []).append({
        "score": int(score),
        "level": int(level),
        "date": datetime.date.today().isoformat(),
    })
    account["scores"].sort(key=lambda e: e["score"], reverse=True)
    del account["scores"][MAX_SCORES:]
    save_accounts(accounts)


def player_best(accounts, key):
    account = accounts.get(key)
    if account is None:
        return None
    scores = account.get("scores", [])
    return max(scores, key=lambda e: e["score"]) if scores else None


def build_leaderboard(accounts):
    """برای هر بازیکن بهترین امتیازش را برمی‌گرداند (جدول رقابتی)."""
    rows = []
    for key, account in accounts.items():
        best = player_best(accounts, key)
        if best:
            rows.append({
                "name": account.get("display", key),
                "score": int(best.get("score", 0)),
                "level": int(best.get("level", 1)),
                "date": str(best.get("date", "")),
            })
    rows.sort(key=lambda r: r["score"], reverse=True)
    return rows[:MAX_SCORES]


def draw_score_table(surf, entries, top_y, highlight_name=None, limit=MAX_SCORES,
                     empty_text="No scores yet. Go play!"):
    if not entries:
        draw_text_center(surf, empty_text, font_small, (150, 150, 170), top_y)
        return
    highlight = (highlight_name or "").lower()
    for i, e in enumerate(entries[:limit]):
        row = (f"{i + 1:>2}. {e['name'][:NAME_MAX_LEN]:<{NAME_MAX_LEN}} "
               f"{e['score']:>6}  Lv {e['level']:<2} {e['date']}")
        is_highlight = e["name"].lower() == highlight
        color = YELLOW if is_highlight else WHITE
        txt = font_small.render(row, True, color)
        x = WIDTH // 2 - txt.get_width() // 2
        y = top_y + i * 30
        if is_highlight:
            bg = pygame.Surface((txt.get_width() + 16, txt.get_height() + 6), pygame.SRCALPHA)
            bg.fill((255, 230, 0, 35))
            surf.blit(bg, (x - 8, y - 3))
        surf.blit(txt, (x, y))



def draw_text_center(surf, text, font, color, y, shadow=True):
    if shadow:
        s = font.render(text, True, BLACK)
        surf.blit(s, (WIDTH // 2 - s.get_width() // 2 + 3, y + 3))
    r = font.render(text, True, color)
    surf.blit(r, (WIDTH // 2 - r.get_width() // 2, y))


def main():
    state = STATE_LOGIN
    player = Player()
    bullets = []
    bullets_enemy = []
    enemies = []
    powerups = []
    score = 0
    level = 1
    spawn_timer = 0
    accounts = load_accounts()
    logged_in = None          # کلید حسابِ واردشده
    username_input = ""
    password_input = ""
    login_focus = 0           # 0 = نام کاربری، 1 = رمز عبور
    login_error = ""
    leaderboard = build_leaderboard(accounts)
    highlight_name = None
    shake = 0

    running = True
    while running:
        dt = clock.tick(FPS)
        keys = pygame.key.get_pressed()

        for event in pygame.event.get():
            if event.type == pygame.QUIT:
                running = False
            if event.type == pygame.KEYDOWN:
                if event.key == pygame.K_ESCAPE:
                    if state == STATE_SCORES:
                        state = STATE_MENU
                    else:
                        running = False

                elif state == STATE_LOGIN:
                    if event.key == pygame.K_TAB:
                        login_focus = 1 - login_focus
                    elif event.key == pygame.K_RETURN:
                        key = username_input.strip().lower()
                        account = accounts.get(key)
                        if account is None:
                            login_error = "No account found. Press F2 to create one"
                        elif not verify_password(password_input, account):
                            login_error = "Wrong password"
                        else:
                            logged_in = key
                            password_input = ""
                            login_error = ""
                            leaderboard = build_leaderboard(accounts)
                            highlight_name = account.get("display", key)
                            state = STATE_MENU
                    elif event.key == pygame.K_F2:
                        key, error = register_account(accounts, username_input, password_input)
                        if key:
                            logged_in = key
                            password_input = ""
                            login_error = ""
                            leaderboard = build_leaderboard(accounts)
                            highlight_name = accounts[key].get("display", key)
                            state = STATE_MENU
                        else:
                            login_error = error
                    elif event.key == pygame.K_BACKSPACE:
                        if login_focus == 0:
                            username_input = username_input[:-1]
                        else:
                            password_input = password_input[:-1]
                    elif event.unicode and event.unicode.isprintable():
                        ch = event.unicode
                        if login_focus == 0:
                            if len(username_input) < NAME_MAX_LEN and not ch.isspace():
                                username_input += ch
                        elif len(password_input) < 24:
                            password_input += ch

                elif state == STATE_MENU:
                    if event.key == pygame.K_SPACE:
                        state = STATE_PLAY
                        player = Player()
                        bullets, bullets_enemy, enemies, powerups = [], [], [], []
                        score, level, spawn_timer = 0, 1, 0
                    elif event.key == pygame.K_l:
                        logged_in = None
                        username_input = ""
                        password_input = ""
                        login_focus = 0
                        login_error = ""
                        highlight_name = None
                        leaderboard = build_leaderboard(accounts)
                        state = STATE_LOGIN

                elif state == STATE_GAMEOVER and event.key == pygame.K_SPACE:
                    state = STATE_SCORES

                elif state == STATE_SCORES:
                    if event.key in (pygame.K_SPACE, pygame.K_RETURN):
                        state = STATE_MENU
                    elif event.key == pygame.K_l:
                        logged_in = None
                        username_input = ""
                        password_input = ""
                        login_focus = 0
                        login_error = ""
                        highlight_name = None
                        leaderboard = build_leaderboard(accounts)
                        state = STATE_LOGIN

        # ---------- به‌روزرسانی ستاره‌ها همیشه ----------
        for st in stars:
            st.update()

        if state == STATE_PLAY:
            player.update(keys)
            if keys[pygame.K_SPACE]:
                player.shoot(bullets)

            spawn_timer += 1
            spawn_rate = max(20, 55 - level * 3)
            if spawn_timer >= spawn_rate:
                spawn_timer = 0
                enemies.append(Enemy(level))

            for b in bullets:
                b.update()
            bullets = [b for b in bullets if not b.offscreen()]

            for b in bullets_enemy:
                b.update()
            bullets_enemy = [b for b in bullets_enemy if not b.offscreen()]

            for e in enemies:
                e.update(bullets_enemy)
            for p in powerups:
                p.update()
            powerups = [p for p in powerups if not p.offscreen()]

            # برخورد گلوله بازیکن با دشمن
            for e in enemies[:]:
                for b in bullets[:]:
                    if e.rect.colliderect(b.rect):
                        if b in bullets:
                            bullets.remove(b)
                        e.hp -= 1
                        spawn_explosion(b.x, b.y, e.color, 6)
                        if e.hp <= 0:
                            spawn_explosion(e.x, e.y, e.color, 22)
                            score += e.score
                            if random.random() < 0.12:
                                powerups.append(PowerUp(e.x, e.y))
                            if e in enemies:
                                enemies.remove(e)
                        break

            enemies = [e for e in enemies if not e.offscreen()]

            # برخورد دشمن با بازیکن
            if player.invincible <= 0:
                for e in enemies[:]:
                    if e.rect.colliderect(player.rect):
                        enemies.remove(e)
                        spawn_explosion(player.x, player.y, RED, 25)
                        player.lives -= 1
                        player.invincible = 90
                        shake = 15
                        break

            # برخورد گلوله دشمن با بازیکن
            if player.invincible <= 0:
                for b in bullets_enemy[:]:
                    if b.rect.colliderect(player.rect):
                        bullets_enemy.remove(b)
                        spawn_explosion(player.x, player.y, RED, 20)
                        player.lives -= 1
                        player.invincible = 90
                        shake = 12
                        break

            # برخورد قدرت ویژه
            for p in powerups[:]:
                if p.rect.colliderect(player.rect):
                    powerups.remove(p)
                    player.lives = min(5, player.lives + 1)
                    spawn_explosion(p.x, p.y, GREEN, 14)

            if player.lives <= 0:
                state = STATE_GAMEOVER
                if logged_in:
                    add_score(accounts, logged_in, score, level)
                    leaderboard = build_leaderboard(accounts)
                    highlight_name = accounts[logged_in].get("display", logged_in)

            # سطح بعدی بر اساس امتیاز
            level = 1 + score // 150

        for p in particles:
            p.update()
        particles[:] = [p for p in particles if p.life > 0]

        if shake > 0:
            shake -= 1

        # ---------- رسم ----------
        offset = (0, 0)
        if shake > 0:
            offset = (random.randint(-shake, shake), random.randint(-shake, shake))

        screen.fill(BLACK)
        for st in stars:
            st.draw(screen)

        game_surf = pygame.Surface((WIDTH, HEIGHT), pygame.SRCALPHA)

        if state in (STATE_PLAY, STATE_GAMEOVER):
            for e in enemies:
                e.draw(game_surf)
            for b in bullets:
                b.draw(game_surf)
            for b in bullets_enemy:
                b.draw(game_surf)
            for p in powerups:
                p.draw(game_surf)
            if state == STATE_PLAY:
                player.draw(game_surf)
            for p in particles:
                p.draw(game_surf)

        screen.blit(game_surf, offset)

        # ---------- HUD ----------
        if state == STATE_PLAY:
            screen.blit(font_small.render(f"Score: {score}", True, WHITE), (16, 14))
            screen.blit(font_small.render(f"Level: {level}", True, YELLOW), (16, 40))
            for i in range(player.lives):
                pygame.draw.polygon(
                    screen, RED,
                    [(WIDTH - 24 - i * 30, 14), (WIDTH - 34 - i * 30, 34), (WIDTH - 14 - i * 30, 34)]
                )

        if state == STATE_LOGIN:
            draw_text_center(screen, "STAR RAIDER", font_big, CYAN, 30)
            draw_text_center(screen, "LOGIN OR CREATE ACCOUNT", font_small, YELLOW, 122)

            field_w = 340
            field_x = WIDTH // 2 - field_w // 2
            fields = [("USERNAME", username_input, False), ("PASSWORD", password_input, True)]
            for i, (label_text, value, masked) in enumerate(fields):
                label_y = 168 + i * 82
                box = pygame.Rect(field_x, label_y + 22, field_w, 46)
                lbl = font_small.render(label_text, True, (140, 140, 160))
                screen.blit(lbl, (field_x + 4, label_y))
                pygame.draw.rect(screen, (25, 25, 45), box, border_radius=8)
                border = CYAN if login_focus == i else (80, 80, 120)
                pygame.draw.rect(screen, border, box, 2, border_radius=8)

                if masked:
                    content = "*" * len(value)
                    placeholder = "your password"
                else:
                    content = value
                    placeholder = "your name"
                show_cursor = login_focus == i and (pygame.time.get_ticks() // 500) % 2 == 0

                if content:
                    text = font_med.render(content + ("|" if show_cursor else ""), True, WHITE)
                    screen.blit(text, (box.x + 12, box.y + 5))
                else:
                    text = font_med.render(placeholder, True, (95, 95, 120))
                    screen.blit(text, (box.x + 12, box.y + 5))
                    if show_cursor:
                        caret = font_med.render("|", True, WHITE)
                        screen.blit(caret, (box.x + 12, box.y + 5))

            if login_error:
                draw_text_center(screen, login_error, font_small, RED, 342)
            else:
                draw_text_center(screen, "One account per player - scores are saved to your account",
                                 font_small, (140, 140, 160), 342)

            draw_text_center(screen, "TAB = Switch field   ENTER = Login   F2 = Create account",
                             font_small, (180, 180, 200), 382)
            draw_text_center(screen, "ESC = Quit", font_small, (180, 180, 200), 410)

        if state == STATE_MENU:
            draw_text_center(screen, "STAR RAIDER", font_big, CYAN, 45)
            draw_text_center(screen, "Press SPACE to Start", font_med, WHITE, 140)
            draw_text_center(screen, "Arrows/WASD = Move   SPACE = Shoot   ESC = Quit", font_small, (180, 180, 200), 188)

            if logged_in and logged_in in accounts:
                who = accounts[logged_in].get("display", logged_in)
                draw_text_center(screen, f"Logged in as: {who}", font_small, GREEN, 228)
                best = player_best(accounts, logged_in)
                if best:
                    draw_text_center(screen, f"Your best: {best['score']}  (Level {best['level']})",
                                     font_small, WHITE, 258)
                else:
                    draw_text_center(screen, "Your best: no games yet", font_small, (180, 180, 200), 258)

            draw_text_center(screen, "TOP SCORES - best per player", font_small, YELLOW, 305)
            draw_score_table(screen, leaderboard, 335, highlight_name=highlight_name, limit=6)
            draw_text_center(screen, "L = Log out   ESC = Quit", font_small, (180, 180, 200), 530)

        if state == STATE_GAMEOVER:
            draw_text_center(screen, "GAME OVER", font_big, RED, 150)
            draw_text_center(screen, f"Score: {score}", font_med, WHITE, 245)
            if logged_in:
                draw_text_center(screen, "Score saved to your account", font_small, GREEN, 305)
            draw_text_center(screen, "Press SPACE to see the score table", font_small, (180, 180, 200), 345)

        if state == STATE_SCORES:
            draw_text_center(screen, "SCORE TABLE", font_big, CYAN, 30)
            draw_text_center(screen, "Best score per player", font_small, YELLOW, 118)
            draw_score_table(screen, leaderboard, 155, highlight_name=highlight_name)
            draw_text_center(screen, "SPACE = Menu    L = Log out    ESC = Quit",
                             font_small, (180, 180, 200), 525)

        pygame.display.flip()

    pygame.quit()
    sys.exit()


if __name__ == "__main__":
    main()