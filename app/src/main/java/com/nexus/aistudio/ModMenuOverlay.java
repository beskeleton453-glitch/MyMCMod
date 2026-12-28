package com.nexus.aistudio;

import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.SeekBar;
import android.widget.TextView;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Pure Android SDK draggable floating ModMenu overlay with 4 categorized tabs
 * (Combat, Movement, Visual, Misc), toggle switches, value sliders, and SharedPreferences persistence.
 */
public class ModMenuOverlay {
    public interface OnSettingChangeListener {
        void onSettingChanged(String key, String valueJson);
    }

    private static final String PREFS_NAME = "nexus_modmenu_prefs";

    private static final int COLOR_BG_PANEL = Color.argb(235, 16, 20, 30);
    private static final int COLOR_BG_HEADER = Color.argb(255, 22, 28, 42);
    private static final int COLOR_BG_CARD = Color.argb(255, 27, 34, 50);
    private static final int COLOR_ACCENT = Color.parseColor("#00E5FF");
    private static final int COLOR_ACCENT_SOFT = Color.argb(55, 0, 229, 255);
    private static final int COLOR_BORDER = Color.argb(110, 0, 229, 255);
    private static final int COLOR_TEXT_PRIMARY = Color.parseColor("#F1F5F9");
    private static final int COLOR_TEXT_MUTED = Color.parseColor("#94A3B8");
    private static final int COLOR_OFF_TRACK = Color.parseColor("#334155");

    private static class ToggleItem {
        final String key;
        final String label;
        final String desc;
        final boolean defaultValue;

        ToggleItem(String key, String label, String desc, boolean defaultValue) {
            this.key = key;
            this.label = label;
            this.desc = desc;
            this.defaultValue = defaultValue;
        }
    }

    private static class SliderItem {
        final String key;
        final String label;
        final String unit;
        final float min;
        final float max;
        final float step;
        final float defaultValue;

        SliderItem(String key, String label, String unit, float min, float max, float step, float defaultValue) {
            this.key = key;
            this.label = label;
            this.unit = unit;
            this.min = min;
            this.max = max;
            this.step = step;
            this.defaultValue = defaultValue;
        }
    }

    private static class CategoryData {
        final String name;
        final List<ToggleItem> toggles = new ArrayList<>();
        final List<SliderItem> sliders = new ArrayList<>();

        CategoryData(String name) {
            this.name = name;
        }
    }

    private final Context context;
    private final FrameLayout rootContainer;
    private final SharedPreferences prefs;
    private final OnSettingChangeListener listener;

    private final Map<String, CategoryData> categories = new LinkedHashMap<>();
    private final Map<String, TextView> tabButtons = new LinkedHashMap<>();

    private FrameLayout floatingButton;
    private TextView floatingBadge;
    private LinearLayout menuPanel;
    private LinearLayout contentContainer;
    private TextView activeCountBadge;

    private String currentTab = "Combat";
    private boolean isOpen = false;
    private final int touchSlop;

    public ModMenuOverlay(Context context, FrameLayout rootContainer, OnSettingChangeListener listener) {
        this.context = context;
        this.rootContainer = rootContainer;
        this.prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        this.listener = listener;
        this.touchSlop = ViewConfiguration.get(context).getScaledTouchSlop();

        initCategories();
        buildFloatingButton();
        buildMenuPanel();
        applyPanelOpacity();
        updateActiveBadges();
        switchTab("Combat");
    }

    private void initCategories() {
        CategoryData combat = new CategoryData("Combat");
        combat.toggles.add(new ToggleItem("killaura", "KillAura", "Tự động tấn công mục tiêu gần", false));
        combat.toggles.add(new ToggleItem("reach", "Reach", "Mở rộng tầm đánh", false));
        combat.toggles.add(new ToggleItem("autoclicker", "AutoClicker", "Tự động tap liên tục", false));
        combat.toggles.add(new ToggleItem("criticals", "Criticals", "Tăng tỉ lệ đòn chí mạng", false));
        combat.toggles.add(new ToggleItem("velocity", "Velocity", "Giảm lực đẩy lùi", false));
        combat.sliders.add(new SliderItem("reach_range", "Tầm đánh (Reach)", "m", 3.0f, 6.0f, 0.1f, 3.5f));
        combat.sliders.add(new SliderItem("cps", "Tốc độ đánh (CPS)", "cps", 1f, 20f, 1f, 10f));
        combat.sliders.add(new SliderItem("knockback_pct", "Knockback", "%", 0f, 100f, 5f, 100f));
        categories.put("Combat", combat);

        CategoryData movement = new CategoryData("Movement");
        movement.toggles.add(new ToggleItem("speed", "Speed", "Tăng tốc độ di chuyển", false));
        movement.toggles.add(new ToggleItem("fly", "Fly", "Chế độ bay tự do", false));
        movement.toggles.add(new ToggleItem("nofall", "NoFall", "Miễn sát thương khi rơi", false));
        movement.toggles.add(new ToggleItem("sprint", "AutoSprint", "Tự động chạy nhanh", true));
        movement.toggles.add(new ToggleItem("step", "Step", "Tự bước lên block cao", false));
        movement.sliders.add(new SliderItem("speed_mult", "Hệ số tốc độ", "x", 1.0f, 5.0f, 0.1f, 1.5f));
        movement.sliders.add(new SliderItem("fly_speed", "Tốc độ bay", "x", 1.0f, 5.0f, 0.1f, 1.8f));
        categories.put("Movement", movement);

        CategoryData visual = new CategoryData("Visual");
        visual.toggles.add(new ToggleItem("esp", "ESP", "Hiện khung định vị đối tượng", false));
        visual.toggles.add(new ToggleItem("fullbright", "Fullbright", "Tăng sáng toàn bản đồ", true));
        visual.toggles.add(new ToggleItem("tracers", "Tracers", "Đường dẫn tới mục tiêu", false));
        visual.toggles.add(new ToggleItem("nametags", "NameTags", "Hiển thị tên rõ hơn", false));
        visual.toggles.add(new ToggleItem("fps_boost", "FPS Boost", "Giảm hiệu ứng nặng để mượt hơn", false));
        visual.sliders.add(new SliderItem("fov", "Góc nhìn (FOV)", "°", 60f, 120f, 1f, 90f));
        visual.sliders.add(new SliderItem("esp_dist", "Khoảng cách ESP", "m", 16f, 128f, 4f, 64f));
        categories.put("Visual", visual);

        CategoryData misc = new CategoryData("Misc");
        misc.toggles.add(new ToggleItem("autorespawn", "AutoRespawn", "Tự hồi sinh ngay lập tức", false));
        misc.toggles.add(new ToggleItem("fastplace", "FastPlace", "Giảm độ trễ đặt block", false));
        misc.toggles.add(new ToggleItem("antiafk", "AntiAFK", "Chống bị kick khi treo máy", false));
        misc.toggles.add(new ToggleItem("hud_overlay", "HUD Overlay", "Hiện trạng thái mod gọn trên màn hình", true));
        misc.sliders.add(new SliderItem("place_delay", "Độ trễ đặt block", "tick", 0f, 10f, 1f, 2f));
        misc.sliders.add(new SliderItem("menu_opacity", "Độ mờ ModMenu", "%", 45f, 100f, 5f, 92f));
        categories.put("Misc", misc);
    }

    private void buildFloatingButton() {
        int size = dp(52);
        floatingButton = new FrameLayout(context);
        GradientDrawable bg = new GradientDrawable();
        bg.setShape(GradientDrawable.OVAL);
        bg.setColor(Color.argb(235, 16, 24, 38));
        bg.setStroke(dp(2), COLOR_ACCENT);
        floatingButton.setBackground(bg);
        floatingButton.setElevation(dp(12));

        TextView icon = new TextView(context);
        icon.setText("MOD");
        icon.setTextColor(COLOR_ACCENT);
        icon.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        icon.setTypeface(Typeface.DEFAULT_BOLD);
        icon.setGravity(Gravity.CENTER);
        floatingButton.addView(icon, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        ));

        floatingBadge = new TextView(context);
        GradientDrawable badgeBg = new GradientDrawable();
        badgeBg.setShape(GradientDrawable.OVAL);
        badgeBg.setColor(Color.parseColor("#EF4444"));
        floatingBadge.setBackground(badgeBg);
        floatingBadge.setTextColor(Color.WHITE);
        floatingBadge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 9);
        floatingBadge.setTypeface(Typeface.DEFAULT_BOLD);
        floatingBadge.setGravity(Gravity.CENTER);
        FrameLayout.LayoutParams badgeLp = new FrameLayout.LayoutParams(dp(18), dp(18), Gravity.TOP | Gravity.END);
        floatingButton.addView(floatingBadge, badgeLp);

        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(size, size);
        lp.gravity = Gravity.TOP | Gravity.END;
        lp.topMargin = dp(90);
        lp.rightMargin = dp(16);
        rootContainer.addView(floatingButton, lp);

        floatingButton.setOnTouchListener(new DragClickListener(floatingButton, this::toggleMenu));
    }

    private void buildMenuPanel() {
        menuPanel = new LinearLayout(context);
        menuPanel.setOrientation(LinearLayout.VERTICAL);
        menuPanel.setVisibility(View.GONE);
        menuPanel.setElevation(dp(16));

        GradientDrawable panelBg = new GradientDrawable();
        panelBg.setColor(COLOR_BG_PANEL);
        panelBg.setCornerRadius(dp(16));
        panelBg.setStroke(dp(1), COLOR_BORDER);
        menuPanel.setBackground(panelBg);

        // Header (draggable)
        LinearLayout header = new LinearLayout(context);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(dp(14), dp(10), dp(10), dp(10));
        GradientDrawable headerBg = new GradientDrawable();
        headerBg.setColor(COLOR_BG_HEADER);
        headerBg.setCornerRadii(new float[]{dp(16), dp(16), dp(16), dp(16), 0, 0, 0, 0});
        header.setBackground(headerBg);

        TextView title = new TextView(context);
        title.setText("NEXUS MODMENU");
        title.setTextColor(COLOR_ACCENT);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        LinearLayout.LayoutParams titleLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        header.addView(title, titleLp);

        activeCountBadge = new TextView(context);
        activeCountBadge.setTextColor(COLOR_TEXT_PRIMARY);
        activeCountBadge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
        activeCountBadge.setPadding(dp(8), dp(2), dp(8), dp(2));
        GradientDrawable pillBg = new GradientDrawable();
        pillBg.setColor(COLOR_ACCENT_SOFT);
        pillBg.setCornerRadius(dp(10));
        activeCountBadge.setBackground(pillBg);
        LinearLayout.LayoutParams pillLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        pillLp.rightMargin = dp(8);
        header.addView(activeCountBadge, pillLp);

        TextView closeBtn = new TextView(context);
        closeBtn.setText("✕");
        closeBtn.setTextColor(COLOR_TEXT_MUTED);
        closeBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        closeBtn.setGravity(Gravity.CENTER);
        closeBtn.setPadding(dp(8), dp(2), dp(8), dp(2));
        closeBtn.setOnClickListener(v -> hideMenu());
        header.addView(closeBtn);

        header.setOnTouchListener(new DragClickListener(menuPanel, null));
        menuPanel.addView(header, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        // Category Tabs
        LinearLayout tabRow = new LinearLayout(context);
        tabRow.setOrientation(LinearLayout.HORIZONTAL);
        tabRow.setPadding(dp(8), dp(8), dp(8), dp(6));
        for (String catName : categories.keySet()) {
            TextView tab = new TextView(context);
            tab.setText(catName);
            tab.setGravity(Gravity.CENTER);
            tab.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            tab.setTypeface(Typeface.DEFAULT_BOLD);
            tab.setPadding(dp(6), dp(8), dp(6), dp(8));
            final String target = catName;
            tab.setOnClickListener(v -> switchTab(target));
            LinearLayout.LayoutParams tabLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            tabLp.leftMargin = dp(3);
            tabLp.rightMargin = dp(3);
            tabRow.addView(tab, tabLp);
            tabButtons.put(catName, tab);
        }
        menuPanel.addView(tabRow, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        // Scrollable content area
        ScrollView scroll = new ScrollView(context);
        contentContainer = new LinearLayout(context);
        contentContainer.setOrientation(LinearLayout.VERTICAL);
        contentContainer.setPadding(dp(10), dp(4), dp(10), dp(10));
        scroll.addView(contentContainer, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        menuPanel.addView(scroll, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        // Footer bar
        LinearLayout footer = new LinearLayout(context);
        footer.setOrientation(LinearLayout.HORIZONTAL);
        footer.setGravity(Gravity.CENTER_VERTICAL);
        footer.setPadding(dp(12), dp(8), dp(12), dp(10));

        TextView resetBtn = new TextView(context);
        resetBtn.setText("Reset mặc định");
        resetBtn.setTextColor(Color.parseColor("#FCA5A5"));
        resetBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        resetBtn.setTypeface(Typeface.DEFAULT_BOLD);
        resetBtn.setPadding(dp(10), dp(6), dp(10), dp(6));
        GradientDrawable resetBg = new GradientDrawable();
        resetBg.setColor(Color.argb(40, 239, 68, 68));
        resetBg.setCornerRadius(dp(8));
        resetBg.setStroke(dp(1), Color.argb(120, 239, 68, 68));
        resetBtn.setBackground(resetBg);
        resetBtn.setOnClickListener(v -> resetAll());
        footer.addView(resetBtn);

        View spacer = new View(context);
        footer.addView(spacer, new LinearLayout.LayoutParams(0, 1, 1f));

        TextView hideBtn = new TextView(context);
        hideBtn.setText("Thu gọn");
        hideBtn.setTextColor(COLOR_ACCENT);
        hideBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        hideBtn.setTypeface(Typeface.DEFAULT_BOLD);
        hideBtn.setPadding(dp(12), dp(6), dp(12), dp(6));
        GradientDrawable hideBg = new GradientDrawable();
        hideBg.setColor(COLOR_ACCENT_SOFT);
        hideBg.setCornerRadius(dp(8));
        hideBtn.setBackground(hideBg);
        hideBtn.setOnClickListener(v -> hideMenu());
        footer.addView(hideBtn);

        menuPanel.addView(footer, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        int panelWidth = Math.min(dp(330), (int) (context.getResources().getDisplayMetrics().widthPixels * 0.90f));
        int panelHeight = Math.min(dp(460), (int) (context.getResources().getDisplayMetrics().heightPixels * 0.72f));
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(panelWidth, panelHeight);
        lp.gravity = Gravity.CENTER;
        rootContainer.addView(menuPanel, lp);
    }

    private void switchTab(String tabName) {
        currentTab = tabName;
        for (Map.Entry<String, TextView> entry : tabButtons.entrySet()) {
            boolean selected = entry.getKey().equals(tabName);
            TextView tv = entry.getValue();
            GradientDrawable bg = new GradientDrawable();
            bg.setCornerRadius(dp(8));
            if (selected) {
                bg.setColor(COLOR_ACCENT_SOFT);
                bg.setStroke(dp(1), COLOR_ACCENT);
                tv.setTextColor(COLOR_ACCENT);
            } else {
                bg.setColor(COLOR_BG_CARD);
                tv.setTextColor(COLOR_TEXT_MUTED);
            }
            tv.setBackground(bg);
        }
        renderCategory(tabName);
    }

    private void renderCategory(String tabName) {
        contentContainer.removeAllViews();
        CategoryData data = categories.get(tabName);
        if (data == null) return;

        for (ToggleItem item : data.toggles) {
            contentContainer.addView(createToggleCard(item));
        }

        if (!data.sliders.isEmpty()) {
            TextView section = new TextView(context);
            section.setText("TINH CHỈNH THÔNG SỐ");
            section.setTextColor(COLOR_TEXT_MUTED);
            section.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
            section.setTypeface(Typeface.DEFAULT_BOLD);
            section.setPadding(dp(4), dp(8), dp(4), dp(4));
            contentContainer.addView(section);

            for (SliderItem item : data.sliders) {
                contentContainer.addView(createSliderCard(item));
            }
        }
    }

    private View createToggleCard(ToggleItem item) {
        boolean enabled = prefs.getBoolean("t_" + item.key, item.defaultValue);

        LinearLayout card = new LinearLayout(context);
        card.setOrientation(LinearLayout.HORIZONTAL);
        card.setGravity(Gravity.CENTER_VERTICAL);
        card.setPadding(dp(12), dp(10), dp(12), dp(10));
        GradientDrawable cardBg = new GradientDrawable();
        cardBg.setColor(COLOR_BG_CARD);
        cardBg.setCornerRadius(dp(10));
        cardBg.setStroke(dp(1), enabled ? COLOR_BORDER : Color.argb(40, 255, 255, 255));
        card.setBackground(cardBg);

        LinearLayout textCol = new LinearLayout(context);
        textCol.setOrientation(LinearLayout.VERTICAL);
        TextView nameTv = new TextView(context);
        nameTv.setText(item.label);
        nameTv.setTextColor(enabled ? COLOR_TEXT_PRIMARY : Color.parseColor("#CBD5E1"));
        nameTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        nameTv.setTypeface(Typeface.DEFAULT_BOLD);
        textCol.addView(nameTv);

        TextView descTv = new TextView(context);
        descTv.setText(item.desc);
        descTv.setTextColor(COLOR_TEXT_MUTED);
        descTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        textCol.addView(descTv);

        card.addView(textCol, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        TextView statePill = new TextView(context);
        statePill.setGravity(Gravity.CENTER);
        statePill.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
        statePill.setTypeface(Typeface.DEFAULT_BOLD);
        statePill.setPadding(dp(10), dp(5), dp(10), dp(5));
        updateToggleStyle(statePill, cardBg, nameTv, enabled);
        card.addView(statePill);

        card.setOnClickListener(v -> {
            boolean next = !prefs.getBoolean("t_" + item.key, item.defaultValue);
            prefs.edit().putBoolean("t_" + item.key, next).apply();
            updateToggleStyle(statePill, cardBg, nameTv, next);
            updateActiveBadges();
            notifyChange(item.key, next ? "true" : "false");
        });

        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = dp(7);
        card.setLayoutParams(lp);
        return card;
    }

    private void updateToggleStyle(TextView pill, GradientDrawable cardBg, TextView nameTv, boolean enabled) {
        GradientDrawable pillBg = new GradientDrawable();
        pillBg.setCornerRadius(dp(12));
        if (enabled) {
            pill.setText("BẬT");
            pill.setTextColor(Color.parseColor("#042F2E"));
            pillBg.setColor(COLOR_ACCENT);
            cardBg.setStroke(dp(1), COLOR_BORDER);
            nameTv.setTextColor(COLOR_TEXT_PRIMARY);
        } else {
            pill.setText("TẮT");
            pill.setTextColor(COLOR_TEXT_MUTED);
            pillBg.setColor(COLOR_OFF_TRACK);
            cardBg.setStroke(dp(1), Color.argb(40, 255, 255, 255));
            nameTv.setTextColor(Color.parseColor("#CBD5E1"));
        }
        pill.setBackground(pillBg);
    }

    private View createSliderCard(SliderItem item) {
        float currentVal = prefs.getFloat("s_" + item.key, item.defaultValue);
        int maxSteps = Math.max(1, Math.round((item.max - item.min) / item.step));
        int currentProgress = clamp(Math.round((currentVal - item.min) / item.step), 0, maxSteps);

        LinearLayout card = new LinearLayout(context);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(12), dp(9), dp(12), dp(9));
        GradientDrawable cardBg = new GradientDrawable();
        cardBg.setColor(COLOR_BG_CARD);
        cardBg.setCornerRadius(dp(10));
        cardBg.setStroke(dp(1), Color.argb(40, 255, 255, 255));
        card.setBackground(cardBg);

        LinearLayout topRow = new LinearLayout(context);
        topRow.setOrientation(LinearLayout.HORIZONTAL);
        TextView labelTv = new TextView(context);
        labelTv.setText(item.label);
        labelTv.setTextColor(COLOR_TEXT_PRIMARY);
        labelTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        labelTv.setTypeface(Typeface.DEFAULT_BOLD);
        topRow.addView(labelTv, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        TextView valueTv = new TextView(context);
        valueTv.setText(formatValue(currentVal, item.step, item.unit));
        valueTv.setTextColor(COLOR_ACCENT);
        valueTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        valueTv.setTypeface(Typeface.DEFAULT_BOLD);
        topRow.addView(valueTv);
        card.addView(topRow);

        SeekBar seekBar = new SeekBar(context);
        seekBar.setMax(maxSteps);
        seekBar.setProgress(currentProgress);
        seekBar.setPadding(dp(4), dp(8), dp(4), dp(2));
        seekBar.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override
            public void onProgressChanged(SeekBar bar, int progress, boolean fromUser) {
                float val = item.min + progress * item.step;
                valueTv.setText(formatValue(val, item.step, item.unit));
                if (fromUser) {
                    prefs.edit().putFloat("s_" + item.key, val).apply();
                    if ("menu_opacity".equals(item.key)) {
                        applyPanelOpacity();
                    }
                    notifyChange(item.key, String.format(Locale.US, "%.2f", val));
                }
            }

            @Override
            public void onStartTrackingTouch(SeekBar bar) {
            }

            @Override
            public void onStopTrackingTouch(SeekBar bar) {
            }
        });
        card.addView(seekBar);

        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = dp(7);
        card.setLayoutParams(lp);
        return card;
    }

    private void applyPanelOpacity() {
        float pct = prefs.getFloat("s_menu_opacity", 92f);
        float alpha = Math.max(0.45f, Math.min(1.0f, pct / 100f));
        if (menuPanel != null) {
            menuPanel.setAlpha(alpha);
        }
    }

    private void updateActiveBadges() {
        int active = 0;
        for (CategoryData cat : categories.values()) {
            for (ToggleItem t : cat.toggles) {
                if (prefs.getBoolean("t_" + t.key, t.defaultValue)) active++;
            }
        }
        if (activeCountBadge != null) {
            activeCountBadge.setText(active + " bật");
        }
        if (floatingBadge != null) {
            floatingBadge.setText(String.valueOf(active));
            floatingBadge.setVisibility(active > 0 ? View.VISIBLE : View.GONE);
        }
    }

    private void resetAll() {
        prefs.edit().clear().apply();
        applyPanelOpacity();
        updateActiveBadges();
        renderCategory(currentTab);
        notifyChange("__reset__", "true");
    }

    public void showMenu() {
        isOpen = true;
        menuPanel.setVisibility(View.VISIBLE);
    }

    public void hideMenu() {
        isOpen = false;
        menuPanel.setVisibility(View.GONE);
    }

    public void toggleMenu() {
        if (isOpen) {
            hideMenu();
        } else {
            showMenu();
        }
    }

    public boolean isMenuOpen() {
        return isOpen;
    }

    public void setToggle(String key, boolean enabled) {
        prefs.edit().putBoolean("t_" + key, enabled).apply();
        updateActiveBadges();
        if (isOpen) renderCategory(currentTab);
    }

    public void setSlider(String key, float value) {
        prefs.edit().putFloat("s_" + key, value).apply();
        if ("menu_opacity".equals(key)) applyPanelOpacity();
        if (isOpen) renderCategory(currentTab);
    }

    public String getConfigJson() {
        JSONObject obj = new JSONObject();
        try {
            for (CategoryData cat : categories.values()) {
                for (ToggleItem t : cat.toggles) {
                    obj.put(t.key, prefs.getBoolean("t_" + t.key, t.defaultValue));
                }
                for (SliderItem s : cat.sliders) {
                    obj.put(s.key, prefs.getFloat("s_" + s.key, s.defaultValue));
                }
            }
        } catch (Exception ignored) {
        }
        return obj.toString();
    }

    private void notifyChange(String key, String valueJson) {
        if (listener != null) {
            listener.onSettingChanged(key, valueJson);
        }
    }

    private String formatValue(float val, float step, String unit) {
        if (step >= 1f) {
            return Math.round(val) + unit;
        }
        return String.format(Locale.US, "%.1f%s", val, unit);
    }

    private int clamp(int val, int min, int max) {
        return Math.max(min, Math.min(max, val));
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, value, context.getResources().getDisplayMetrics()));
    }

    private class DragClickListener implements View.OnTouchListener {
        private final View targetView;
        private final Runnable onClick;
        private float downRawX, downRawY;
        private float startX, startY;
        private boolean moved;

        DragClickListener(View targetView, Runnable onClick) {
            this.targetView = targetView;
            this.onClick = onClick;
        }

        @Override
        public boolean onTouch(View v, MotionEvent event) {
            switch (event.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    downRawX = event.getRawX();
                    downRawY = event.getRawY();
                    startX = targetView.getX();
                    startY = targetView.getY();
                    moved = false;
                    return true;
                case MotionEvent.ACTION_MOVE:
                    float dx = event.getRawX() - downRawX;
                    float dy = event.getRawY() - downRawY;
                    if (Math.hypot(dx, dy) > touchSlop) {
                        moved = true;
                    }
                    if (moved) {
                        float maxX = Math.max(0, rootContainer.getWidth() - targetView.getWidth());
                        float maxY = Math.max(0, rootContainer.getHeight() - targetView.getHeight());
                        float nextX = Math.max(0, Math.min(maxX, startX + dx));
                        float nextY = Math.max(0, Math.min(maxY, startY + dy));
                        targetView.setX(nextX);
                        targetView.setY(nextY);
                    }
                    return true;
                case MotionEvent.ACTION_UP:
                    if (!moved && onClick != null) {
                        onClick.run();
                    }
                    return true;
                default:
                    return false;
            }
        }
    }
}
