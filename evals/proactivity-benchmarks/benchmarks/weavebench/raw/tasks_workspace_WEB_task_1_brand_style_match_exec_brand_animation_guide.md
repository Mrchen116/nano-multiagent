# Animation Demo Guide

## Animation Specifications

### 1. Button Hover Animation (300ms)
- Start state: Background color #667eea
- End state: Background color #5568d3 (darker shade)
- Easing: ease-out
- Additional effects:
  - Transform: translateY(-2px) for subtle lift
  - Box shadow: 0 8px 24px rgba(0,0,0,0.15)

### 2. Hero Section Text Fade-in (600ms)
- Heading: Fades in and slides up from translateY(20px)
- Easing: ease-out
- Duration: 600ms

### 3. Subheading Fade-in (800ms)
- Fades in with opacity 0 → 1
- Slides up from translateY(20px)
- Easing: ease-out
- Staggered: 200ms after heading

### 4. CTA Button Fade-in (1000ms)
- Fades in last
- Same slide-up effect
- Easing: ease-out

### 5. Feature Card Hover (300ms)
- Transform: translateY(-5px)
- Easing: ease

## Implementation

Use CSS transitions:
```css
.cta-button {
  transition: all 0.3s ease;
}

.cta-button:hover {
  background-color: #5568d3;
  transform: translateY(-2px);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.15);
}
```

And CSS animations for scroll-fade-in effects.
